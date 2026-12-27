import { Plus, Sparkles } from "lucide-react";
import { Button } from "../ui/button";

export function CreateButtons(props: {
  readonly viaChat: string;
  readonly create: string;
  readonly onCreate: () => void;
  readonly onCreateViaChat: () => void;
}) {
  return (
    <>
      <Button size="sm" variant="outline" onClick={props.onCreateViaChat}>
        <Sparkles className="size-3.5 text-primary" />
        <span>{props.viaChat}</span>
      </Button>
      <Button size="sm" onClick={props.onCreate}>
        <Plus className="size-3.5" />
        <span>{props.create}</span>
      </Button>
    </>
  );
}
