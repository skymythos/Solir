import { useState } from "react";
import { Link2, Plus } from "lucide-react";
import type { ConnectorDeepLinkPrefill } from "@solir/protocol";
import { activeConnectorCluster, parseConnectorDeepLinkUrl } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";
import { ActiveClusterCard, ClusterProfilesList } from "./ConnectorClusterProfiles";

interface PairDraftState {
  readonly prefillStamp: number;
  readonly endpointUrl: string;
  readonly label: string;
  readonly pairingCode: string;
}

const EMPTY_PREFILL: ConnectorDeepLinkPrefill = {
  endpointUrl: "",
  label: "",
  pairingCode: "",
  receivedAtMs: 0,
};

function resolvePairDraft(
  draft: PairDraftState | null,
  prefill: ConnectorDeepLinkPrefill | null
): PairDraftState {
  const source = prefill ?? EMPTY_PREFILL;
  if (draft !== null && draft.prefillStamp === source.receivedAtMs) {
    return draft;
  }
  return {
    prefillStamp: source.receivedAtMs,
    endpointUrl: source.endpointUrl,
    label: source.label,
    pairingCode: source.pairingCode,
  };
}

function PairClusterForm({
  draft,
  busy,
  hasPrefill,
  canCancel,
  onFieldOrDeepLink,
  onPair,
  onCancel,
}: {
  draft: PairDraftState;
  busy: boolean;
  hasPrefill: boolean;
  canCancel: boolean;
  onFieldOrDeepLink: (field: "endpointUrl" | "label" | "pairingCode", value: string) => void;
  onPair: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  let pairButtonText = t("connector.pairAction");
  if (busy) {
    pairButtonText = t("connector.pairingBusy");
  }
  const submitDisabled = busy || !draft.endpointUrl.trim() || !draft.pairingCode.trim();

  return (
    <div className="space-y-3 rounded-2xl border border-border/75 bg-card/85 p-4">
      {hasPrefill && (
        <div className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-foreground">
          <Link2 className="size-3.5 shrink-0 text-primary" />
          <span>{t("connector.deepLinkPrefilledNotice")}</span>
        </div>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Input
          value={draft.endpointUrl}
          onChange={(e) => onFieldOrDeepLink("endpointUrl", e.target.value)}
          placeholder={t("connector.endpointPlaceholder")}
          aria-label={t("connector.endpointLabel")}
        />
        <Input
          value={draft.label}
          onChange={(e) => onFieldOrDeepLink("label", e.target.value)}
          placeholder={t("connector.clusterNamePlaceholder")}
          aria-label={t("connector.clusterNameLabel")}
        />
        <Input
          value={draft.pairingCode}
          onChange={(e) => onFieldOrDeepLink("pairingCode", e.target.value)}
          placeholder={t("connector.pairingCodePlaceholder")}
          aria-label={t("connector.pairingCodeLabel")}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {t("connector.deepLinkPasteHint")}
        </span>
        <div className="flex items-center gap-2">
          {canCancel && (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {t("connector.cancelAction")}
            </Button>
          )}
          <Button type="button" size="sm" disabled={submitDisabled} onClick={onPair}>
            <Plus className="mr-1.5 size-3.5" />
            {pairButtonText}
          </Button>
        </div>
      </div>
    </div>
  );
}

function nextDraftForInput(
  draft: PairDraftState,
  field: "endpointUrl" | "label" | "pairingCode",
  value: string
): PairDraftState {
  const parsedLink = parseConnectorDeepLinkUrl(value);
  if (parsedLink?.kind === "pair") {
    return {
      prefillStamp: draft.prefillStamp,
      endpointUrl: parsedLink.endpointUrl,
      label: parsedLink.label || draft.label,
      pairingCode: parsedLink.pairingCode || draft.pairingCode,
    };
  }
  return { ...draft, [field]: value };
}

function submitPairDraft(
  dispatch: ReturnType<typeof useDispatch>,
  draft: PairDraftState,
  hasPrefill: boolean
): boolean {
  if (!draft.endpointUrl.trim() || !draft.pairingCode.trim()) return false;
  void dispatch({
    kind: "connector.pair",
    endpointUrl: draft.endpointUrl.trim(),
    label: draft.label.trim(),
    pairingCode: draft.pairingCode.trim(),
  });
  if (hasPrefill) void dispatch({ kind: "connector.clearDeepLinkPrefill" });
  return true;
}

function computeHeroFlags(
  hasActiveCluster: boolean,
  activeClusterId: string,
  showAddForm: boolean,
  hasPrefill: boolean
) {
  return {
    showAddButton: hasActiveCluster && !showAddForm,
    formVisible: !hasActiveCluster || showAddForm || hasPrefill,
    canCancel: showAddForm && hasActiveCluster,
    activeId: activeClusterId,
  };
}

export function ConnectorClusterHeroCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const busy = useSlice((s) => s.connectorPairingBusy);
  const profiles = useSlice((s) => s.connector.profiles);
  const activeCluster = useSlice(activeConnectorCluster);
  const prefill = useSlice((s) => s.connectorDeepLinkPrefill);
  const [draftState, setDraftState] = useState<PairDraftState | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const draft = resolvePairDraft(draftState, prefill);
  const flags = computeHeroFlags(
    activeCluster !== null,
    activeCluster?.clusterId ?? "",
    showAddForm,
    prefill !== null
  );

  const handlePair = () => {
    if (busy) return;
    if (submitPairDraft(dispatch, draft, prefill !== null)) setShowAddForm(false);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            {t("settings.tabConnector")}
          </h2>
          <p className="text-[13px] text-muted-foreground">{t("connector.unpairedHint")}</p>
        </div>
        {flags.showAddButton && (
          <Button type="button" variant="outline" size="sm" onClick={() => setShowAddForm(true)}>
            <Plus className="mr-1.5 size-3.5" />
            {t("connector.pairNewCluster")}
          </Button>
        )}
      </div>
      {activeCluster && <ActiveClusterCard cluster={activeCluster} />}
      {flags.formVisible && (
        <PairClusterForm
          draft={draft}
          busy={busy}
          hasPrefill={prefill !== null}
          canCancel={flags.canCancel}
          onFieldOrDeepLink={(field, value) =>
            setDraftState(nextDraftForInput(draft, field, value))
          }
          onPair={handlePair}
          onCancel={() => setShowAddForm(false)}
        />
      )}
      {profiles.length > 1 && (
        <ClusterProfilesList profiles={profiles} activeClusterId={flags.activeId} />
      )}
    </div>
  );
}
