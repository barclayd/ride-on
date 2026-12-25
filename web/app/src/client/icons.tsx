import {
  CircleAlert,
  CircleCheck,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudHail,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  DropletOff,
  Moon,
  Sun,
  Thermometer,
  TriangleAlert,
  Wind,
} from 'lucide-static';
import { unsafeHTML } from 'remix/component';
import { board } from './board.ts';
import type { IconName, Tone } from './view.ts';

export const ICONS: Record<IconName, string> = {
  thermometer: Thermometer,
  wind: Wind,
  sun: Sun,
  cloudSun: CloudSun,
  cloud: Cloud,
  cloudFog: CloudFog,
  moon: Moon,
  cloudMoon: CloudMoon,
  dropletOff: DropletOff,
  cloudRain: CloudRain,
  cloudDrizzle: CloudDrizzle,
  cloudSnow: CloudSnow,
  cloudHail: CloudHail,
  cloudLightning: CloudLightning,
};
export const TONES: Record<Tone, string> = {
  meets: CircleCheck,
  close: CircleAlert,
  low: TriangleAlert,
};

/** A lucide icon, inline so it takes the text colour. The SVGs are the package's own, never user input. */
export const icon = (svg: string, extra = '') => (
  <i
    class={extra ? `icon ${extra}` : 'icon'}
    aria-hidden="true"
    innerHTML={unsafeHTML(svg)}
  />
);

/** The route's identity colour; panels use the tokens, which lift in Dark Mode. */
export const colour = (id: string) => {
  const slot = board.slots.get(id);
  return slot === undefined
    ? 'var(--route-unscored)'
    : `var(--route-${slot + 1})`;
};
