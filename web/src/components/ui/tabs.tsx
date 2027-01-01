import * as React from 'react';
import { Tabs as TabsPrimitive } from 'radix-ui';

import { cn } from '@/lib/utils';

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn('flex min-w-0 flex-col gap-2', className)}
      {...props}
    />
  );
}

function trackActiveTab(list: HTMLElement, indicator: HTMLSpanElement) {
  const selector = ':scope > [data-slot="tabs-trigger"]';
  let previous: { tab: HTMLElement; box: string } | undefined;

  function measure() {
    const tab = list.querySelector<HTMLElement>(`${selector}[data-state="active"]`);
    if (!tab || !tab.offsetWidth || !tab.offsetHeight) {
      indicator.hidden = true;
      previous = undefined;
      return;
    }

    // Offsets share the indicator's scrollable coordinate space, including wrapped rows.
    const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = tab;
    const box = [left, top, width, height].join(',');
    // A resize notification after a selection change must not cancel the slide.
    if (previous?.tab === tab && previous.box === box) return;
    indicator.style.transitionProperty = previous && previous.tab !== tab ? '' : 'none';
    indicator.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    indicator.style.width = `${width}px`;
    indicator.style.height = `${height}px`;
    indicator.hidden = false;
    previous = { tab, box };
  }

  const resize = new ResizeObserver(measure);
  function observeSizes() {
    resize.disconnect();
    resize.observe(list);
    // A changing count on an earlier tab can move the active tab without resizing it.
    list.querySelectorAll(selector).forEach((tab) => resize.observe(tab));
  }
  const mutations = new MutationObserver((records) => {
    if (records.some((record) => record.type === 'childList' && record.target === list)) {
      observeSizes();
    }
    measure();
  });
  mutations.observe(list, {
    attributes: true,
    attributeFilter: ['data-state'],
    childList: true,
    subtree: true,
  });
  observeSizes();
  measure();
  return () => {
    mutations.disconnect();
    resize.disconnect();
  };
}

function TabsList({
  className,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List>) {
  const indicatorRef = React.useRef<HTMLSpanElement>(null);
  React.useLayoutEffect(() => {
    const indicator = indicatorRef.current;
    if (!indicator?.parentElement) return;
    if (typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
    return trackActiveTab(indicator.parentElement, indicator);
  }, []);

  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        'relative inline-flex h-control w-fit max-w-full items-center justify-start overflow-x-auto [scrollbar-width:thin] gap-0.5 rounded-[9px] bg-[#ececf0] p-[3px] text-muted-foreground dark:bg-muted/85',
        className,
      )}
      {...props}
    >
      <span
        ref={indicatorRef}
        data-slot="tabs-indicator"
        aria-hidden="true"
        hidden
        className="pointer-events-none absolute top-0 left-0 z-0 rounded-[6px] bg-card shadow-[0_1px_3px_rgba(16,18,24,0.10),0_0_0_1px_rgba(16,18,24,0.04)] transition-[transform,width,height] duration-200 ease-out motion-reduce:transition-none dark:bg-accent dark:shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
      />
      {children}
    </TabsPrimitive.List>
  );
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative z-10 inline-flex h-full flex-1 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[6px] px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-[color] duration-150 hover:text-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        'data-[state=active]:text-foreground',
        'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
        className,
      )}
      {...props}
    />
  );
}

const TabsContent = TabsPrimitive.Content;

export { Tabs, TabsList, TabsTrigger, TabsContent };
