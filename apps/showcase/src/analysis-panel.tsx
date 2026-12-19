import { useEffect, useState, type ReactNode } from "react";
import { IconButton, Sidebar, Drawer } from "@eacsu/mina-ui";
import { SlidersHorizontal } from "lucide-react";

export function useAnalysisPanel(parameters: ReactNode, breakpoint = 850) {
  const query = `(max-width:${breakpoint}px)`;
  const [side, expand] = useState(true);
  const [drawer, show] = useState(false);
  const [mobile, compact] = useState(() => matchMedia(query).matches);

  useEffect(() => {
    const media = matchMedia(query);
    const update = () => {
      compact(media.matches);
      show(false);
    };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return {
    toggle: (
      <IconButton
        label="分析参数"
        selected={mobile ? drawer : side}
        aria-expanded={mobile ? drawer : side}
        onClick={() => (mobile ? show(true) : expand(!side))}
      >
        <SlidersHorizontal aria-hidden="true" />
      </IconButton>
    ),
    content: mobile ? (
      <Drawer title="分析参数" open={drawer} onOpenChange={show}>
        {parameters}
      </Drawer>
    ) : (
      <Sidebar
        id="parameters"
        title="分析参数"
        open={side}
        defaultWidth={320}
        maxWidth={420}
        onOpenChange={expand}
      >
        {parameters}
      </Sidebar>
    ),
  };
}
