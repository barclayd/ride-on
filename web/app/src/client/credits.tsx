import type { Attribution } from '@ride-on/core/types';
import type { Panel } from './view.ts';

/** Apple's licence asks for its mark, linked to its sources, beside what came from its forecast. */
export const mark = ({ text, url, logo }: Attribution) => (
  <a class="mark" href={url} target="_blank" rel="noreferrer">
    {logo ? (
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset={logo.darkUrl} />
        <img src={logo.lightUrl} alt={text} referrerpolicy="no-referrer" />
      </picture>
    ) : (
      text
    )}
  </a>
);

export const foot = ({
  updated,
  attribution,
}: NonNullable<Panel['footer']>) => (
  <div class="footer">
    {updated}
    {attribution.map((credit) => (
      <div key={credit.url}>{mark(credit)}</div>
    ))}
  </div>
);
