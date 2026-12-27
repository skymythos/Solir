import type { EnrichedThreadItem, ThreadFilterCategory } from "../../lib/threadOverviewModel";

interface ThreadActions {
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
}

export interface ThreadItemProps extends ThreadActions {
  readonly item: EnrichedThreadItem;
  readonly selected: boolean;
}

export interface ThreadGroupProps extends ThreadActions {
  readonly items: readonly EnrichedThreadItem[];
  readonly selectedId: string | null;
}

export interface ThreadViewProps extends ThreadGroupProps {
  readonly activeFilter: ThreadFilterCategory;
}
