import { Fragment, type ReactNode } from "react";
import {
  isPlainRecord,
  resolveActionContext,
  resolveDynamicValue,
  type A2uiComponentNode,
} from "@solir/stave";
import { MarkdownContent } from "../MarkdownContent";
import { Button } from "../ui/button";
import { Separator } from "../ui/primitives";
import { resolveStringProp, type A2uiNodeRenderer, type A2uiRenderContext } from "./a2uiHelpers";
import {
  renderCheckBox,
  renderChoicePicker,
  renderDateTimeInput,
  renderSlider,
  renderTextField,
} from "./a2uiInputNodes";
import {
  renderAudioPlayer,
  renderIcon,
  renderImage,
  renderModal,
  renderTabs,
  renderVideo,
} from "./a2uiLayoutMediaNodes";

const MAX_A2UI_DEPTH = 12;

function renderStaticChildren(
  ctx: A2uiRenderContext,
  rawChildren: unknown,
  depth: number,
  scopePath?: string
): ReactNode[] {
  if (Array.isArray(rawChildren)) {
    return rawChildren
      .filter((id): id is string => typeof id === "string")
      .map((id) => <Fragment key={id}>{ctx.renderChild(id, depth + 1, scopePath)}</Fragment>);
  }
  if (!isPlainRecord(rawChildren)) return [];
  const tplComp = rawChildren.componentId;
  const tplPath = rawChildren.path;
  if (typeof tplComp !== "string" || typeof tplPath !== "string") return [];
  const listVal = resolveDynamicValue(ctx.snapshot.dataModel, { "@path": tplPath }, scopePath);
  if (!Array.isArray(listVal)) return [];
  return listVal.map((_item, idx) => (
    <Fragment key={`${tplPath}/${idx}`}>
      {ctx.renderChild(tplComp, depth + 1, `${tplPath}/${idx}`)}
    </Fragment>
  ));
}

const ROW_JUSTIFY_CLASSES: Readonly<Record<string, string>> = {
  center: "justify-center",
  end: "justify-end",
  spaceBetween: "justify-between",
  spaceAround: "justify-around",
  spaceEvenly: "justify-evenly",
};

const renderColumn: A2uiNodeRenderer = (node, ctx, depth, scopePath) => (
  <div key={node.id} className="flex min-w-0 flex-col gap-2.5">
    {renderStaticChildren(ctx, node.props.children, depth, scopePath)}
  </div>
);

const renderRow: A2uiNodeRenderer = (node, ctx, depth, scopePath) => {
  const justify = resolveStringProp(ctx, node.props.justify, scopePath);
  const justifyCls = ROW_JUSTIFY_CLASSES[justify] ?? "justify-start";
  return (
    <div key={node.id} className={`flex min-w-0 flex-wrap items-center gap-2.5 ${justifyCls}`}>
      {renderStaticChildren(ctx, node.props.children, depth, scopePath)}
    </div>
  );
};

const renderList: A2uiNodeRenderer = (node, ctx, depth, scopePath) => {
  const direction = resolveStringProp(ctx, node.props.direction, scopePath);
  let dirCls = "flex-col";
  if (direction === "horizontal") dirCls = "flex-row flex-wrap";
  return (
    <div key={node.id} className={`flex min-w-0 gap-2 ${dirCls}`}>
      {renderStaticChildren(ctx, node.props.children, depth, scopePath)}
    </div>
  );
};

const renderCard: A2uiNodeRenderer = (node, ctx, depth, scopePath) => {
  const childId = node.props.child;
  if (typeof childId !== "string") return null;
  return (
    <div key={node.id} className="rounded-xl border border-border bg-card/85 p-3">
      {ctx.renderChild(childId, depth + 1, scopePath)}
    </div>
  );
};

const renderDivider: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const axis = resolveStringProp(ctx, node.props.axis, scopePath);
  if (axis === "vertical") return <Separator key={node.id} orientation="vertical" />;
  return <Separator key={node.id} orientation="horizontal" />;
};

const renderText: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const text = resolveStringProp(ctx, node.props.text, scopePath);
  const variant = resolveStringProp(ctx, node.props.variant, scopePath);
  if (variant === "caption") {
    return (
      <p key={node.id} className="m-0 text-xs text-muted-foreground">
        {text}
      </p>
    );
  }
  return <MarkdownContent key={node.id} content={text} />;
};

function getButtonVariant(rawVariant: string): "default" | "secondary" | "ghost" {
  if (rawVariant === "primary") return "default";
  if (rawVariant === "borderless") return "ghost";
  return "secondary";
}

function extractActionEvent(action: unknown): {
  readonly name: string;
  readonly contextTemplate: unknown;
} | null {
  if (!isPlainRecord(action) || !isPlainRecord(action.event)) return null;
  if (typeof action.event.name !== "string" || !action.event.name.trim()) return null;
  return { name: action.event.name, contextTemplate: action.event.context };
}

function renderButtonLabel(
  node: A2uiComponentNode,
  ctx: A2uiRenderContext,
  depth: number,
  scopePath?: string
): ReactNode {
  const childId = node.props.child;
  if (typeof childId === "string") {
    return ctx.renderChild(childId, depth + 1, scopePath);
  }
  return node.id;
}

const renderButton: A2uiNodeRenderer = (node, ctx, depth, scopePath) => {
  const variant = resolveStringProp(ctx, node.props.variant, scopePath);
  const parsedEvent = extractActionEvent(node.props.action);

  const handleClick = () => {
    if (!parsedEvent) return;
    const context = resolveActionContext(
      ctx.snapshot.dataModel,
      parsedEvent.contextTemplate,
      scopePath
    );
    void ctx.dispatch({
      kind: "a2ui.submitAction",
      sessionId: ctx.sessionId,
      blockId: ctx.blockId,
      surfaceId: ctx.snapshot.surfaceId,
      sourceComponentId: node.id,
      actionName: parsedEvent.name,
      context,
    });
  };

  return (
    <Button
      key={node.id}
      size="sm"
      variant={getButtonVariant(variant)}
      disabled={ctx.submitting || !parsedEvent}
      onClick={handleClick}
    >
      {renderButtonLabel(node, ctx, depth, scopePath)}
    </Button>
  );
};

const CATALOG_RENDERERS: Readonly<Record<string, A2uiNodeRenderer>> = {
  Column: renderColumn,
  Row: renderRow,
  List: renderList,
  Card: renderCard,
  Tabs: renderTabs,
  Modal: renderModal,
  Divider: renderDivider,
  Text: renderText,
  Image: renderImage,
  Icon: renderIcon,
  Video: renderVideo,
  AudioPlayer: renderAudioPlayer,
  Button: renderButton,
  TextField: renderTextField,
  CheckBox: renderCheckBox,
  ChoicePicker: renderChoicePicker,
  Slider: renderSlider,
  DateTimeInput: renderDateTimeInput,
};

export function renderA2uiNode(
  ctx: A2uiRenderContext,
  componentId: string,
  depth: number,
  scopePath?: string
): ReactNode {
  if (depth > MAX_A2UI_DEPTH) return null;
  const node = ctx.snapshot.componentsById[componentId];
  if (!node) return null;
  const renderer = CATALOG_RENDERERS[node.component];
  if (!renderer) {
    return (
      <div
        key={node.id}
        className="rounded-lg border border-border bg-secondary/45 px-2.5 py-1.5 text-xs text-muted-foreground"
      >
        {ctx.t("a2ui.unsupportedComponent")}: {node.component}
      </div>
    );
  }
  return renderer(node, ctx, depth, scopePath);
}
