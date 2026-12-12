import type { PortraitStyle } from '../lib/partners';

// Tile order in the two atlases is independent of preset order and of the skill bundle.
const originals = ['poteto', 'matt', 'garry', 'echo', 'pawel', 'willow'];
const additions = ['jesse', 'baoyu', 'amber', 'sky', 'pearl', 'spark', 'iris', 'ruby', 'cat', 'corgi', 'panda', 'robot'];

interface PartnerAvatarProps {
  avatar: string;
  size?: number;
  variant?: PortraitStyle;
}

export default function PartnerAvatar({ avatar, size = 44, variant = 'clay' }: PartnerAvatarProps) {
  const extra = additions.includes(avatar);
  const index = (extra ? additions : originals).indexOf(avatar);
  if (index < 0) {
    return (
      <span aria-hidden="true" className="inline-flex shrink-0 select-none items-center justify-center rounded-full bg-fill-2"
        style={{ width: size, height: size, fontSize: size * 0.58 }}>{avatar}</span>
    );
  }
  const columns = extra ? 4 : 3;
  const rows = extra ? 3 : 2;
  // Inset the tile edges to avoid bleeding at fractional zoom.
  return (
    <span aria-hidden="true" data-portrait={avatar} data-portrait-style={variant} className="relative inline-block shrink-0 overflow-hidden rounded-full bg-fill-2 align-middle"
      style={{ width: size, height: size }}>
      <span className="absolute -inset-[3%]" style={{
        backgroundImage: `url("/partners/${variant}${extra ? '-more' : ''}.webp")`,
        backgroundSize: `${columns * 100}% ${rows * 100}%`,
        backgroundPosition: `${index % columns * 100 / (columns - 1)}% ${Math.floor(index / columns) * 100 / (rows - 1)}%`,
      }} />
    </span>
  );
}
