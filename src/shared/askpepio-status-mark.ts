// Inline the Ask Pepio mark on startup pages that must work without external assets.
// Geometry from extensions/nexus-agent-core/docs/logo/svg/ask-pepio-mark.svg.
export function askPepioStatusMark(className: string, gradientId: string): string {
  return `<svg class="${className}" viewBox="0 0 336 380" aria-hidden="true" focusable="false"><defs><linearGradient id="${gradientId}" gradientUnits="userSpaceOnUse" x1="166" y1="66" x2="454" y2="398"><stop stop-color="#FF7A45"/><stop offset="1" stop-color="#F2385A"/></linearGradient></defs><g transform="translate(-142 -42)" fill="url(#${gradientId})"><circle cx="288" cy="232" r="92" fill="none" stroke="url(#${gradientId})" stroke-width="60"/><path d="M166 232 H226 V328 Q226 334 221.8 338.2 L174.5 385.5 Q166 394 166 382 Z"/><path d="M414 66 Q420.4 99.6 454 106 Q420.4 112.4 414 146 Q407.6 112.4 374 106 Q407.6 99.6 414 66Z"/></g></svg>`;
}
