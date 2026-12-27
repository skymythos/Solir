import { FileQuestion } from "lucide-react";
import type { BrowserSlotTab } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { Button } from "../../ui/button";
import { useTabMenu } from "../../ui/useTabMenu";

type Failure = NonNullable<BrowserSlotTab["failure"]>;

export function BrowserFailurePage({ failure, retry }: { failure: Failure; retry: () => void }) {
  const { t } = useI18n();
  const { ref } = useTabMenu();
  const { host, reason } = failure;
  const title = {
    dns: t("page.dns", { host }),
    offline: t("page.offline", { host }),
    refused: t("page.refused", { host }),
    certificate: t("page.certificate", { host }),
    timeout: t("page.timeout", { host }),
    other: t("page.other", { host }),
  } satisfies Record<Failure["reason"], string>;
  const local = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::|$)/i.test(host);
  return (
    <div
      ref={ref}
      role="alert"
      className="absolute inset-0 z-10 overflow-y-auto bg-background px-6 py-10 text-[13px] leading-[1.55] text-muted-foreground"
    >
      <div className="mx-auto flex min-h-[75%] max-w-md flex-col justify-center">
        <FileQuestion aria-hidden="true" className="mb-5 size-10 stroke-[1.4]" />
        <h2 className="text-xl font-medium tracking-tight text-foreground">
          {t("page.cannotReach")}
        </h2>
        <p className="mt-2 break-words">{title[reason]}</p>
        <p className="mt-5">{t("page.try")}</p>
        <ul className="ms-5 mt-1 list-disc space-y-0.5">
          {local && <li>{t("page.checkLocal")}</li>}
          {!local && <li>{t("page.checkConnection")}</li>}
          <li>{t("page.checkDns")}</li>
        </ul>
        <Button size="sm" className="mt-6 self-start rounded-full px-4" onClick={() => retry()}>
          {t("page.retry")}
        </Button>
      </div>
    </div>
  );
}
