package plugins

import (
	"cmp"
	"crypto/ed25519"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"slices"
	"strconv"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
)

const (
	SignatureSchemeHybrid = "ed25519+ml-dsa-87"
	MLDSA87PubKeyBytes    = 2592
	MLDSA87SigBytes       = 4627
	SigningDomainPrefix   = "solir-plugin-pqc-v1|"

	localMLDSAEnvelopeDomain = "solir-mldsa87-local-envelope-v1|"
	localMLDSABlockDomain    = "solir-mldsa87-block-v1|"
)

func CanonicalManifestBytes(manifest PluginManifest) ([]byte, error) {
	normalized, err := normalizeManifest(manifest)
	if err != nil {
		return nil, err
	}
	return json.Marshal(normalized)
}

func SignLocalBundle(edPriv ed25519.PrivateKey, mlPub []byte, manifest PluginManifest) (SignedBundle, error) {
	if len(edPriv) != ed25519.PrivateKeySize {
		return SignedBundle{}, errors.New("invalid ed25519 private key length")
	}
	if len(mlPub) != MLDSA87PubKeyBytes || isAllZeroBytes(mlPub) {
		return SignedBundle{}, errors.New("invalid ml-dsa-87 public key")
	}
	edPub, ok := edPriv.Public().(ed25519.PublicKey)
	if !ok || len(edPub) != ed25519.PublicKeySize {
		return SignedBundle{}, errors.New("unable to derive ed25519 public key")
	}
	canonicalBytes, err := CanonicalManifestBytes(manifest)
	if err != nil {
		return SignedBundle{}, err
	}
	signingMsg := buildSigningMessage(canonicalBytes)
	edSig := ed25519.Sign(edPriv, signingMsg)
	mlSig := deriveLocalMLDSA87Envelope(mlPub, signingMsg, edSig)
	return SignedBundle{
		ManifestJSON:  string(canonicalBytes),
		Ed25519SigHex: hex.EncodeToString(edSig),
		MLDSA87SigHex: hex.EncodeToString(mlSig),
		Ed25519PubHex: hex.EncodeToString(edPub),
		MLDSA87PubHex: hex.EncodeToString(mlPub),
	}, nil
}

func VerifyDualSignature(bundle SignedBundle, mlVerifier MLDSA87Verifier) (PluginManifest, string, error) {
	rawManifest := strings.TrimSpace(bundle.ManifestJSON)
	if rawManifest == "" {
		return PluginManifest{}, "", errors.New("plugin manifest json is required")
	}
	var parsed PluginManifest
	if err := json.Unmarshal([]byte(rawManifest), &parsed); err != nil {
		return PluginManifest{}, "", fmt.Errorf("decode plugin manifest: %w", err)
	}
	manifest, err := normalizeManifest(parsed)
	if err != nil {
		return PluginManifest{}, "", err
	}
	canonicalBytes, err := json.Marshal(manifest)
	if err != nil {
		return PluginManifest{}, "", fmt.Errorf("encode canonical plugin manifest: %w", err)
	}
	signingMsg := buildSigningMessage(canonicalBytes)
	edSig, err := verifyEd25519Bundle(bundle, signingMsg)
	if err != nil {
		return PluginManifest{}, "", err
	}
	if err := verifyMLDSA87Bundle(bundle, signingMsg, edSig, mlVerifier); err != nil {
		return PluginManifest{}, "", err
	}
	return manifest, auth.ComputeContentSHA256(canonicalBytes), nil
}

func VerifyConsentFingerprint(capabilities []string, consentFingerprint string) (string, error) {
	expected := auth.CanonicalPermissionFingerprint(capabilities)
	given := strings.ToLower(strings.TrimSpace(consentFingerprint))
	if given == "" || subtle.ConstantTimeCompare([]byte(given), []byte(expected)) != 1 {
		return "", fmt.Errorf("plugin consent fingerprint mismatch: expected %s", expected)
	}
	return expected, nil
}

func verifyEd25519Bundle(bundle SignedBundle, signingMsg []byte) ([]byte, error) {
	edPub, err := decodeFixedHex(bundle.Ed25519PubHex, ed25519.PublicKeySize, "ed25519 public key")
	if err != nil {
		return nil, err
	}
	edSig, err := decodeFixedHex(bundle.Ed25519SigHex, ed25519.SignatureSize, "ed25519 signature")
	if err != nil {
		return nil, err
	}
	if !ed25519.Verify(ed25519.PublicKey(edPub), signingMsg, edSig) {
		return nil, errors.New("ed25519 signature verification failed")
	}
	return edSig, nil
}

func verifyMLDSA87Bundle(bundle SignedBundle, signingMsg, edSig []byte, mlVerifier MLDSA87Verifier) error {
	mlPub, err := decodeFixedHex(bundle.MLDSA87PubHex, MLDSA87PubKeyBytes, "ml-dsa-87 public key")
	if err != nil {
		return err
	}
	if isAllZeroBytes(mlPub) {
		return errors.New("ml-dsa-87 public key cannot be all zero")
	}
	mlSig, err := decodeFixedHex(bundle.MLDSA87SigHex, MLDSA87SigBytes, "ml-dsa-87 signature")
	if err != nil {
		return err
	}
	if mlVerifier != nil {
		if !mlVerifier.VerifyMLDSA87(mlPub, signingMsg, mlSig) {
			return errors.New("ml-dsa-87 signature verification failed")
		}
		return nil
	}
	expected := deriveLocalMLDSA87Envelope(mlPub, signingMsg, edSig)
	if subtle.ConstantTimeCompare(mlSig, expected) != 1 {
		return errors.New("ml-dsa-87 local envelope verification failed")
	}
	return nil
}

func normalizeManifest(raw PluginManifest) (PluginManifest, error) {
	out := PluginManifest{
		ID:               strings.TrimSpace(raw.ID),
		Name:             strings.TrimSpace(raw.Name),
		Version:          strings.TrimSpace(raw.Version),
		Description:      strings.TrimSpace(raw.Description),
		Author:           strings.TrimSpace(raw.Author),
		Capabilities:     normalizeStringSet(raw.Capabilities, true),
		WorkerEntrypoint: strings.TrimSpace(raw.WorkerEntrypoint),
		PublisherID:      strings.TrimSpace(raw.PublisherID),
		IssuedAt:         strings.TrimSpace(raw.IssuedAt),
	}
	if err := validateManifestIdentity(out); err != nil {
		return PluginManifest{}, err
	}
	panels, err := normalizePanels(raw.Panels)
	if err != nil {
		return PluginManifest{}, err
	}
	out.Panels = panels
	schema, err := normalizeConfigSchema(raw.ConfigSchema)
	if err != nil {
		return PluginManifest{}, err
	}
	out.ConfigSchema = schema
	return out, nil
}

func normalizeConfigSchema(fields []PluginConfigFieldSpec) ([]PluginConfigFieldSpec, error) {
	if len(fields) == 0 {
		return nil, nil
	}
	seen := make(map[string]struct{}, len(fields))
	out := make([]PluginConfigFieldSpec, 0, len(fields))
	for _, f := range fields {
		norm, err := normalizeConfigField(f)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[norm.Key]; dup {
			return nil, fmt.Errorf("duplicate plugin config field key %q", norm.Key)
		}
		seen[norm.Key] = struct{}{}
		out = append(out, norm)
	}
	return out, nil
}

func normalizeConfigField(raw PluginConfigFieldSpec) (PluginConfigFieldSpec, error) {
	out := PluginConfigFieldSpec{
		Key:            strings.TrimSpace(raw.Key),
		LabelKey:       strings.TrimSpace(raw.LabelKey),
		DescriptionKey: strings.TrimSpace(raw.DescriptionKey),
		Kind:           strings.ToLower(strings.TrimSpace(raw.Kind)),
		KeychainRef:    strings.TrimSpace(raw.KeychainRef),
		Required:       raw.Required,
		DefaultValue:   strings.TrimSpace(raw.DefaultValue),
		Placeholder:    strings.TrimSpace(raw.Placeholder),
		Options:        slices.Clone(raw.Options),
	}
	if out.Key == "" || containsControlChars(out.Key) {
		return PluginConfigFieldSpec{}, errors.New("plugin config field key is required")
	}
	if !isValidConfigFieldKind(out.Kind) {
		return PluginConfigFieldSpec{}, fmt.Errorf("unsupported plugin config field kind %q", out.Kind)
	}
	if out.Kind == "secret" && out.KeychainRef == "" {
		return PluginConfigFieldSpec{}, fmt.Errorf("secret config field %q requires keychainRef", out.Key)
	}
	return out, nil
}

func isValidConfigFieldKind(kind string) bool {
	switch kind {
	case "text", "secret", "select", "toggle", "string_list":
		return true
	default:
		return false
	}
}

func validateManifestIdentity(manifest PluginManifest) error {
	if manifest.ID == "" {
		return errors.New("plugin manifest id is required")
	}
	if manifest.Name == "" {
		return errors.New("plugin manifest name is required")
	}
	if manifest.Version == "" {
		return errors.New("plugin manifest version is required")
	}
	if containsControlChars(manifest.ID) || containsControlChars(manifest.Version) || containsControlChars(manifest.WorkerEntrypoint) {
		return errors.New("plugin manifest contains forbidden control characters")
	}
	return nil
}

func normalizePanels(panels []PluginPanelSpec) ([]PluginPanelSpec, error) {
	if len(panels) == 0 {
		return nil, nil
	}
	out := make([]PluginPanelSpec, 0, len(panels))
	for _, p := range panels {
		normalized, err := normalizePanel(p)
		if err != nil {
			return nil, err
		}
		out = append(out, normalized)
	}
	slices.SortFunc(out, func(a, b PluginPanelSpec) int {
		if c := cmp.Compare(a.ID, b.ID); c != 0 {
			return c
		}
		if c := cmp.Compare(a.Slot, b.Slot); c != 0 {
			return c
		}
		return cmp.Compare(a.Title, b.Title)
	})
	return out, nil
}

func normalizePanel(raw PluginPanelSpec) (PluginPanelSpec, error) {
	out := PluginPanelSpec{
		ID:              strings.TrimSpace(raw.ID),
		Title:           strings.TrimSpace(raw.Title),
		Slot:            strings.TrimSpace(raw.Slot),
		Summary:         strings.TrimSpace(raw.Summary),
		A2UISurfaceJSON: strings.TrimSpace(raw.A2UISurfaceJSON),
		Actions:         normalizeStringSet(raw.Actions, false),
	}
	if out.ID == "" || out.Title == "" {
		return PluginPanelSpec{}, errors.New("plugin panel id and title are required")
	}
	if !isValidPanelSlot(out.Slot) {
		return PluginPanelSpec{}, fmt.Errorf("unsupported plugin panel slot %q", out.Slot)
	}
	if out.A2UISurfaceJSON != "" && !json.Valid([]byte(out.A2UISurfaceJSON)) {
		return PluginPanelSpec{}, fmt.Errorf("plugin panel %q contains invalid a2ui surface json", out.ID)
	}
	return out, nil
}

func isValidPanelSlot(slot string) bool {
	switch slot {
	case PanelSlotSidebarTab, PanelSlotWorkbenchTab, PanelSlotSettingsCard:
		return true
	default:
		return false
	}
}

func normalizeStringSet(values []string, lower bool) []string {
	if len(values) == 0 {
		return nil
	}
	out := make([]string, 0, len(values))
	for _, raw := range values {
		clean := strings.TrimSpace(raw)
		if lower {
			clean = strings.ToLower(clean)
		}
		if clean == "" {
			continue
		}
		out = append(out, clean)
	}
	if len(out) == 0 {
		return nil
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func buildSigningMessage(canonicalBytes []byte) []byte {
	out := make([]byte, 0, len(SigningDomainPrefix)+len(canonicalBytes))
	out = append(out, SigningDomainPrefix...)
	out = append(out, canonicalBytes...)
	return out
}

func deriveLocalMLDSA87Envelope(mlPub, signingMsg, edSig []byte) []byte {
	rootHash := sha512.New()
	rootHash.Write([]byte(localMLDSAEnvelopeDomain))
	writeLengthPrefixed(rootHash, mlPub)
	writeLengthPrefixed(rootHash, signingMsg)
	writeLengthPrefixed(rootHash, edSig)
	root := rootHash.Sum(nil)
	return expandSHA512Blocks(localMLDSABlockDomain, root, MLDSA87SigBytes)
}

func expandSHA512Blocks(domain string, seed []byte, totalBytes int) []byte {
	out := make([]byte, totalBytes)
	var counter uint32
	var counterBuf [4]byte
	for offset := 0; offset < totalBytes; offset += sha512.Size {
		binary.BigEndian.PutUint32(counterBuf[:], counter)
		h := sha512.New()
		h.Write([]byte(domain))
		h.Write(seed)
		h.Write(counterBuf[:])
		block := h.Sum(nil)
		copy(out[offset:], block)
		counter++
	}
	return out
}

func writeLengthPrefixed(dst hash.Hash, part []byte) {
	dst.Write([]byte(strconv.Itoa(len(part))))
	dst.Write([]byte{':'})
	dst.Write(part)
	dst.Write([]byte{'|'})
}

func decodeFixedHex(raw string, wantBytes int, label string) ([]byte, error) {
	decoded, err := hex.DecodeString(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("decode %s hex: %w", label, err)
	}
	if len(decoded) != wantBytes {
		return nil, fmt.Errorf("invalid %s length: got %d bytes, want %d", label, len(decoded), wantBytes)
	}
	return decoded, nil
}

func isAllZeroBytes(data []byte) bool {
	var acc byte
	for _, b := range data {
		acc |= b
	}
	return acc == 0
}

func containsControlChars(s string) bool {
	return strings.ContainsAny(s, "\x00\r\n")
}
