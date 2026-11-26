export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <rect width="28" height="28" rx="8" fill="#18181b" />
      <path
        d="M14 6.5c-3.9 0-7 3-7 6.8 0 4.6 7 8.7 7 8.7s7-4.1 7-8.7c0-3.8-3.1-6.8-7-6.8Z"
        fill="#ffffff"
      />
      <circle cx="14" cy="13.2" r="2.6" fill="#1456f0" />
    </svg>
  );
}
