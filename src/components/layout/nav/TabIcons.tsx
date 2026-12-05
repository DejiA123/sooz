/**
 * The bottom bar's icons, like the owner's other app (thepowerhouse, components/nav/TabIcons.tsx):
 * an outline for each tab, and a solid version for the open tab and for every tab seen through the
 * glass lens. The solid ones are solid shapes with their details cut out (fill-rule evenodd), since
 * filling an outline icon turns it into a blob; the glass (liquidLensGL.ts `paintTabs`) fills these
 * same shapes, so they must stay plain paths / circles.
 */
import type { SVGProps } from "react";

type Props = SVGProps<SVGSVGElement>;

const Solid = ({ children, ...props }: Props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
    {children}
  </svg>
);

/** Outline house matching lucide's stroke style. */
export const HomeOutline = (props: Props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
    <path d="M3.5 10.4a2 2 0 0 1 .7-1.5l6.5-5.6a2 2 0 0 1 2.6 0l6.5 5.6a2 2 0 0 1 .7 1.5V19a2 2 0 0 1-2 2h-3.5v-5.5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1V21H5.5a2 2 0 0 1-2-2z" />
  </svg>
);

/** House with its door cut out (thepowerhouse's HomeSolid) */
const HomeSolid = (props: Props) => (
  <Solid {...props}>
    <path
      fillRule="evenodd"
      d="M10.6 2.9a2.2 2.2 0 0 1 2.8 0l7.1 5.8c.6.5 1 1.2 1 2V19a2.6 2.6 0 0 1-2.6 2.6H15V16a1.6 1.6 0 0 0-1.6-1.6h-2.8A1.6 1.6 0 0 0 9 16v5.6H5.1A2.6 2.6 0 0 1 2.5 19v-8.3c0-.8.4-1.5 1-2z"
    />
  </Solid>
);

/** A bold magnifying glass: a thick ring and its handle */
const DiscoverSolid = (props: Props) => (
  <Solid {...props}>
    <path fillRule="evenodd" d="M11 2.2a8.8 8.8 0 1 1 0 17.6 8.8 8.8 0 0 1 0-17.6zm0 3a5.8 5.8 0 1 0 0 11.6 5.8 5.8 0 0 0 0-11.6z" />
    <path d="M16.4 18.5a1.5 1.5 0 0 1 2.1-2.1l3.6 3.6a1.5 1.5 0 0 1-2.1 2.1z" />
  </Solid>
);

/** A rounded square with its plus cut out */
const CreateSolid = (props: Props) => (
  <Solid {...props}>
    <path
      fillRule="evenodd"
      d="M6 2.5h12A3.5 3.5 0 0 1 21.5 6v12a3.5 3.5 0 0 1-3.5 3.5H6A3.5 3.5 0 0 1 2.5 18V6A3.5 3.5 0 0 1 6 2.5zm6 4.6a1 1 0 0 0-1 1V11H8.1a1 1 0 0 0 0 2H11v2.9a1 1 0 0 0 2 0V13h2.9a1 1 0 0 0 0-2H13V8.1a1 1 0 0 0-1-1z"
    />
  </Solid>
);

/** A round speech bubble */
const InboxSolid = (props: Props) => (
  <Solid {...props}>
    <path d="M12 2.4a9.6 9.6 0 1 1-4.3 18.2l-4.6 1.3a.9.9 0 0 1-1.1-1.1l1.3-4.6A9.6 9.6 0 0 1 12 2.4z" />
  </Solid>
);

/** A person in a circle, cut out of a solid disc */
const YouSolid = (props: Props) => (
  <Solid {...props}>
    <path
      fillRule="evenodd"
      d="M12 2.2a9.8 9.8 0 1 1 0 19.6 9.8 9.8 0 0 1 0-19.6zm0 4a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8zm0 8.6c-2.7 0-5 1.3-6.1 3.2a7.8 7.8 0 0 0 12.2 0c-1.1-1.9-3.4-3.2-6.1-3.2z"
    />
  </Solid>
);

export const SOLID_TAB_ICONS: Record<string, (p: Props) => JSX.Element> = {
  home: HomeSolid,
  discover: DiscoverSolid,
  create: CreateSolid,
  inbox: InboxSolid,
  you: YouSolid,
};
