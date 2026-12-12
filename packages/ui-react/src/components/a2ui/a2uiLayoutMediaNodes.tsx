import { isPlainRecord } from "@solir/stave";
import { AlertCircle, Check, Circle, Info, Sparkles } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "../ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { isSafeHttpOrImageUrl, resolveStringProp, type A2uiNodeRenderer } from "./a2uiHelpers";

export const renderTabs: A2uiNodeRenderer = (node, ctx, depth, scopePath) => {
  const rawTabs = node.props.tabs;
  if (!Array.isArray(rawTabs) || rawTabs.length === 0) return null;
  const items: { title: string; child: string; value: string }[] = [];
  for (let i = 0; i < rawTabs.length; i += 1) {
    const entry = rawTabs[i];
    if (!isPlainRecord(entry) || typeof entry.child !== "string") continue;
    const title = resolveStringProp(ctx, entry.title, scopePath) || String(i + 1);
    items.push({ title, child: entry.child, value: `tab-${i}` });
  }
  const firstTab = items[0];
  if (!firstTab) return null;
  return (
    <Tabs key={node.id} defaultValue={firstTab.value} className="w-full">
      <TabsList>
        {items.map((item) => (
          <TabsTrigger key={item.value} value={item.value}>
            {item.title}
          </TabsTrigger>
        ))}
      </TabsList>
      {items.map((item) => (
        <TabsContent key={item.value} value={item.value}>
          {ctx.renderChild(item.child, depth + 1, scopePath)}
        </TabsContent>
      ))}
    </Tabs>
  );
};

export const renderModal: A2uiNodeRenderer = (node, ctx, depth, scopePath) => {
  const triggerId = node.props.trigger;
  const contentId = node.props.content;
  if (typeof triggerId !== "string" || typeof contentId !== "string") return null;
  return (
    <Dialog key={node.id}>
      <DialogTrigger asChild>{ctx.renderChild(triggerId, depth + 1, scopePath)}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{ctx.t("a2ui.badge")}</DialogTitle>
        </DialogHeader>
        {ctx.renderChild(contentId, depth + 1, scopePath)}
      </DialogContent>
    </Dialog>
  );
};

export const renderImage: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const url = resolveStringProp(ctx, node.props.url, scopePath);
  if (!isSafeHttpOrImageUrl(url, true)) return null;
  const alt = resolveStringProp(ctx, node.props.description, scopePath);
  return (
    <img
      key={node.id}
      src={url}
      alt={alt}
      className="max-h-60 rounded-lg border border-border object-contain"
    />
  );
};

const ICON_MAP: Readonly<Record<string, typeof Circle>> = {
  check: Check,
  info: Info,
  warning: AlertCircle,
  error: AlertCircle,
  sparkles: Sparkles,
};

export const renderIcon: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const name = resolveStringProp(ctx, node.props.name, scopePath).toLowerCase();
  const IconComp = ICON_MAP[name] ?? Circle;
  return <IconComp key={node.id} className="size-4 shrink-0 text-primary" aria-hidden="true" />;
};

export const renderVideo: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const url = resolveStringProp(ctx, node.props.url, scopePath);
  if (!isSafeHttpOrImageUrl(url, false)) return null;
  return (
    <video
      key={node.id}
      src={url}
      controls
      className="max-h-60 w-full rounded-lg border border-border"
    >
      <track kind="captions" />
    </video>
  );
};

export const renderAudioPlayer: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const url = resolveStringProp(ctx, node.props.url, scopePath);
  if (!isSafeHttpOrImageUrl(url, false)) return null;
  return (
    <audio key={node.id} src={url} controls className="w-full">
      <track kind="captions" />
    </audio>
  );
};
