import { PlaybackShortcuts } from "@eacsu/mina-audio/playback";
import { StrictMode, Suspense, useRef, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Check, Copy, Search, PanelLeftOpen } from "lucide-react";
import {
  ThemeProvider,
  TopBar,
  Sidebar,
  SidebarToggle,
  Dialog,
  ContentList,
  ContentListItem,
  IconButton,
  SearchInput,
} from "@eacsu/mina-ui";
import "@eacsu/mina-ui/styles.css";
import "@eacsu/mina-audio/styles.css";
import { Laboratory } from "./laboratory";
import { entries } from "./catalog";
import "./gallery.css";

const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
if (favicon) {
  const lightIcon = favicon.href;
  const darkIcon = new URL("favicon-dark.svg", lightIcon).href;
  const darkPreference = window.matchMedia("(prefers-color-scheme: dark)");
  const updateFavicon = () => {
    favicon.href = darkPreference.matches ? darkIcon : lightIcon;
  };
  updateFavicon();
  darkPreference.addEventListener("change", updateFavicon);
}

const catalog = [...entries, { id: "stream", title: "长音频回听", group: "工作台", code: "openAudioStream" }];
const groups = [...new Set(catalog.filter((item) => item.id !== "performance").map((item) => item.group))];
function Gallery() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, show] = useState(false);
  const [expanded, expand] = useState(true);
  const [slug, setSlug] = useState(location.hash.slice(1));
  const [search, setSearch] = useState("");
  const [copied, setCopied] = useState(false);
  const entry = entries.find((item) => item.id === slug) ?? entries[0];
  const lab = !slug || slug === "lab" || slug === "stream";
  useEffect(() => {
    const onHash = () => {
      setSlug(location.hash.slice(1));
      setCopied(false);
      show(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const sections = [
    {
      id: "catalog",
      label: "组件目录",
      groups: groups.map((label) => ({
        label,
        links: catalog
          .filter((i) => i.group === label)
          .map((i) => ({ label: i.title, href: "#" + i.id, current: i.id === slug })),
      })),
    },
  ];
  const shown = catalog.filter((item) =>
    (item.title + item.id + item.group + item.code.split("}")[0])
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timeout);
  }, [copied]);
  async function copy() {
    const code = document.querySelector("pre code")!;
    try {
      await navigator.clipboard.writeText(entry.code);
      setCopied(true);
    } catch {
      const selection = window.getSelection();
      selection?.selectAllChildren(code);
      setCopied(document.execCommand("copy"));
    }
  }
  return (
    <ThemeProvider storageKey="mina-audio:theme" className="gallery">
      <TopBar
        sticky
        brand={
          <a href="#" className="wordmark">
            <span className="mark" aria-hidden="true" />
            Mina Audio
          </a>
        }
        sections={sections}
        links={[
          { label: "音频实验室", href: "#lab", current: !slug || slug === "lab" },
          { label: "性能测试", href: "#performance", current: slug === "performance" },
        ]}
        actions={
          <IconButton
            ref={trigger}
            label="查找组件"
            onClick={() => {
              setSearch("");
              show(true);
            }}
          >
            <Search aria-hidden="true" />
          </IconButton>
        }
      />
      <Dialog title="查找组件" open={open} onOpenChange={show} returnFocusTo={trigger.current}>
        <SearchInput
          autoFocus
          className="catalog-search"
          value={search}
          aria-label="查找组件"
          placeholder="搜索名称、分类或组件名"
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && shown.length) {
              location.hash = shown[0].id;
              show(false);
            }
          }}
        />
        <ContentList
          aria-label="搜索结果"
          onClick={(e) => {
            if ((e.target as Element).closest("a")) show(false);
          }}
        >
          {shown.map((item) => (
            <ContentListItem key={item.id} title={item.title} meta={item.group} href={"#" + item.id} />
          ))}
        </ContentList>
        {!shown.length && <p role="status">没有匹配的组件</p>}
      </Dialog>
      {lab ? (
        <Laboratory key={slug} stream={slug === "stream"} />
      ) : (
        <div className="layout">
          {entry.id !== "performance" && (
            <Sidebar
              id="siblings"
              side="left"
              title={entry.group}
              open={expanded}
              onOpenChange={expand}
              defaultWidth={240}
              minWidth={200}
              maxWidth={320}
            >
              <ContentList>
                {catalog
                  .filter((i) => i.group === entry.group)
                  .map((item) => (
                    <ContentListItem
                      key={item.id}
                      href={"#" + item.id}
                      title={item.title}
                      aria-current={item.id === entry.id ? "page" : undefined}
                      actions={item.id === entry.id ? <Check size={16} aria-hidden="true" /> : undefined}
                    />
                  ))}
              </ContentList>
            </Sidebar>
          )}
          <main key={entry.id}>
            {!expanded && entry.id !== "performance" && (
              <SidebarToggle
                className="siblings-toggle"
                controls="siblings"
                open={expanded}
                onOpenChange={expand}
                autoFocus
                aria-label={"展开" + entry.group}
                title={"展开" + entry.group}
              >
                <PanelLeftOpen size={18} />
              </SidebarToggle>
            )}
            <h1>{entry.title}</h1>
            <p className="intro">{entry.description}</p>
            <section className="preview">
              <Suspense fallback={<p role="status">正在加载组件…</p>}>
                <entry.Demo />
              </Suspense>
            </section>
            <div className="code-title">
              <h2>使用示例</h2>
              <IconButton label={copied ? "已复制" : "复制代码"} onClick={copy} selected={copied}>
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </IconButton>
            </div>
            <pre>
              <code>{entry.code}</code>
            </pre>
          </main>
        </div>
      )}
    </ThemeProvider>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlaybackShortcuts value="global">
      <Gallery />
    </PlaybackShortcuts>
  </StrictMode>,
);
