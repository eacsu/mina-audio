const bars = [
  5, 9, 14, 8, 18, 28, 20, 11, 16, 31, 40, 26, 15, 9, 18, 25, 14, 22, 35, 26, 12, 8, 16, 21, 13, 8, 5,
];

/** A fraction from 0 to 1 describes the named stage only. Omit it when the total is unknown. */
export function AudioLoading({ label, fraction }: { label: string; fraction?: number }) {
  const percent =
    fraction === undefined || !Number.isFinite(fraction)
      ? undefined
      : Math.floor(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div className="ma-audio-loading">
      <div className="ma-audio-loading-wave" role="progressbar" aria-label={label} aria-valuenow={percent}>
        {bars.map((height, i) => (
          <i
            key={i}
            style={{
              height,
              animationDelay: `${-1600 + i * 56}ms`,
              opacity: percent !== undefined && (i + 0.5) * 100 > percent * bars.length ? 0.25 : 1,
            }}
          />
        ))}
      </div>
      <div role="status">
        {label}
        {percent !== undefined && <span aria-hidden="true">{percent}%</span>}
      </div>
    </div>
  );
}
