export function FilePathLabel({ path }: { readonly path: string }) {
  const basenameStart = path.lastIndexOf("/") + 1;
  return (
    <span className="inline-flex min-w-0 max-w-full items-baseline align-baseline" title={path}>
      <span dir="rtl" className="min-w-0 truncate font-normal text-muted-foreground">
        <bdi dir="ltr">{path.slice(0, basenameStart)}</bdi>
      </span>
      <span className="min-w-0 max-w-full shrink-0 truncate font-medium text-foreground">
        {path.slice(basenameStart)}
      </span>
    </span>
  );
}
