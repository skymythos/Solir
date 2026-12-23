package plugins

import (
	"cmp"
	"crypto/ed25519"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/cloudflare/circl/sign/mldsa/mldsa87"

	"github.com/SkyMythos-ai/skybot/internal/auth"
)

const (
	SignatureSchemeHybrid = "ed25519+ml-dsa-87"
	MLDSA87PubKeyBytes    = mldsa87.PublicKeySize
	MLDSA87SigBytes       = mldsa87.SignatureSize
	MLDSA87SeedBytes      = mldsa87.SeedSize
	SigningDomainPrefix   = "solir-plugin-pqc-v1|"
)

func GenerateDeterministicMLDSA87Key(seed [32]byte) (*mldsa87.PublicKey, *mldsa87.PrivateKey) {
	return mldsa87.NewKeyFromSeed(&seed)
}

func CanonicalManifestBytes(manifest PluginManifest) ([]byte, error) {
	normalized, err := normalizeManifest(manifest)
	if err != nil {
		return nil, err
	}
	return json.Marshal(normalized)
}

func SignLocalBundle(edPriv ed25519.PrivateKey, mlPriv *mldsa87.PrivateKey, manifest PluginManifest) (SignedBundle, error) {
	if len(edPriv) != ed25519.PrivateKeySize {
		return SignedBundle{}, errors.New("invalid ed25519 private key length")
	}
	edPub, ok := edPriv.Public().(ed25519.PublicKey)
	if !ok || len(edPub) != ed25519.PublicKeySize {
		return SignedBundle{}, errors.New("unable to derive ed25519 public key")
	}
	mlPubBytes, err := marshalMLDSA87PublicKey(mlPriv)
	if err != nil {
		return SignedBundle{}, err
	}
	canonicalBytes, err := CanonicalManifestBytes(manifest)
	if err != nil {
		return SignedBundle{}, err
	}
	signingMsg := buildSigningMessage(canonicalBytes)
	edSig := ed25519.Sign(edPriv, signingMsg)
	mlSig := make([]byte, MLDSA87SigBytes)
	if err := mldsa87.SignTo(mlPriv, signingMsg, nil, false, mlSig); err != nil {
		return SignedBundle{}, fmt.Errorf("sign ml-dsa-87: %w", err)
	}
	return SignedBundle{
		ManifestJSON:  string(canonicalBytes),
		Ed25519SigHex: hex.EncodeToString(edSig),
		MLDSA87SigHex: hex.EncodeToString(mlSig),
		Ed25519PubHex: hex.EncodeToString(edPub),
		MLDSA87PubHex: hex.EncodeToString(mlPubBytes),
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
	if err := verifyEd25519Bundle(bundle, signingMsg); err != nil {
		return PluginManifest{}, "", err
	}
	if err := verifyMLDSA87Bundle(bundle, signingMsg, mlVerifier); err != nil {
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

func marshalMLDSA87PublicKey(mlPriv *mldsa87.PrivateKey) ([]byte, error) {
	if mlPriv == nil {
		return nil, errors.New("ml-dsa-87 private key is required")
	}
	mlPub, ok := mlPriv.Public().(*mldsa87.PublicKey)
	if !ok || mlPub == nil {
		return nil, errors.New("unable to derive ml-dsa-87 public key")
	}
	mlPubBytes, err := mlPub.MarshalBinary()
	if err != nil || len(mlPubBytes) != MLDSA87PubKeyBytes || isAllZeroBytes(mlPubBytes) {
		return nil, errors.New("invalid ml-dsa-87 public key")
	}
	return mlPubBytes, nil
}

func verifyEd25519Bundle(bundle SignedBundle, signingMsg []byte) error {
	edPub, err := decodeFixedHex(bundle.Ed25519PubHex, ed25519.PublicKeySize, "ed25519 public key")
	if err != nil {
		return err
	}
	edSig, err := decodeFixedHex(bundle.Ed25519SigHex, ed25519.SignatureSize, "ed25519 signature")
	if err != nil {
		return err
	}
	if !ed25519.Verify(ed25519.PublicKey(edPub), signingMsg, edSig) {
		return errors.New("ed25519 signature verification failed")
	}
	return nil
}

func verifyMLDSA87Bundle(bundle SignedBundle, signingMsg []byte, mlVerifier MLDSA87Verifier) error {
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
	var pk mldsa87.PublicKey
	if err := pk.UnmarshalBinary(mlPub); err != nil {
		return fmt.Errorf("unmarshal ml-dsa-87 public key: %w", err)
	}
	if !mldsa87.Verify(&pk, signingMsg, nil, mlSig) {
		return errors.New("ml-dsa-87 signature verification failed")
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
		WorkerSHA256:     strings.ToLower(strings.TrimSpace(raw.WorkerSHA256)),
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
	out.Viewers, err = normalizeViewers(raw.Viewers, out)
	if err != nil {
		return PluginManifest{}, err
	}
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
	if manifest.WorkerSHA256 != "" {
		if _, err := decodeFixedHex(manifest.WorkerSHA256, 32, "worker sha256"); err != nil {
			return err
		}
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
