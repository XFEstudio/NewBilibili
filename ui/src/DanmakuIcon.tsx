export function DanmakuIcon({size = 18}: {size?: number}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="弹幕">
    <rect x="1.2" y="2.5" width="21.6" height="19" rx="4" stroke="currentColor" strokeWidth="1.8"/>
    <text x="12" y="17.4" textAnchor="middle" fill="currentColor" fontSize="14" fontWeight="700">弹</text>
  </svg>
}
