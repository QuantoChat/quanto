export function EclipseMark() {
  return (
    <svg viewBox="0 0 96 96" aria-hidden="true">
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M43 4C20 4 4 20 4 42s17 38 40 38c5 0 10-1 14-3L92 94 56 64c17-6 26-19 26-33C82 15 65 4 43 4Zm9 7c17 0 27 11 27 26 0 16-12 29-29 29S21 53 21 37c0-15 13-26 31-26Z"
      />
    </svg>
  );
}
export function Wordmark() {
  return (
    <svg viewBox="0 0 330 76" aria-hidden="true">
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="5.4"
        strokeLinecap="square"
        strokeLinejoin="round"
      >
        <path d="M46 33C46 18 38 13 26 13S6 20 6 33s8 20 20 20 20-7 20-20Zm0-17v54l-8-7" />
        <path d="M65 16v22c0 10 6 15 16 15s17-6 17-15V16" />
        <path d="M158 33c0-13-8-20-20-20s-20 7-20 20 8 20 20 20 20-7 20-20Zm0-17v37" />
        <path d="M178 53V16m0 17c0-13 8-20 18-20s17 7 17 20v20" />
        <path d="M242 3v39c0 8 5 11 14 11h4m-31-37h31" />
        <path d="M320 33c0-13-8-20-20-20s-20 7-20 20 8 20 20 20 20-7 20-20Z" />
      </g>
    </svg>
  );
}
export default function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={"brand afterlight-brand" + (compact ? " compact" : "")}
      role="img"
      aria-label="Quanto"
    >
      <EclipseMark />
      {!compact && <Wordmark />}
    </span>
  );
}
