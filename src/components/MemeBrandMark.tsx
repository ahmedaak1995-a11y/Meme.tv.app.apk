export const MEME_ICON_SRC =
  '/assets/aistudio/file_000000004c1882109507933285d46893_65aa535d.png';

interface MemeBrandMarkProps {
  compact?: boolean;
}

export function MemeBrandMark({ compact = false }: MemeBrandMarkProps) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 select-none">
      <img
        src={MEME_ICON_SRC}
        alt="ميمي MEME"
        className={`${
          compact ? 'h-8 w-8 rounded-lg' : 'h-9 w-9 rounded-xl'
        } object-cover ring-1 ring-[#E50914]/60 shadow-[0_0_16px_-4px_rgba(229,9,20,0.85)]`}
      />
      <span className="inline-flex flex-col leading-none text-right">
        <span
          className={`font-display font-extrabold tracking-tight text-white ${
            compact ? 'text-base' : 'text-lg'
          }`}
        >
          ميمي
        </span>
        <span className="font-mono-num text-[9px] font-semibold tracking-[0.22em] text-[#FF3B47]">
          MEME
        </span>
      </span>
    </span>
  );
}
