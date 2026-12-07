import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** The home-screen icon: the mark on the brand green, the door light so it reads on a phone. */
export default function AppleIcon() {
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", background: "#1f6b5c" }}>
      <svg width="180" height="180" viewBox="-3 -3 30 30">
        <path d="M4 22V10a8 8 0 0 1 16 0v12z" fill="#f6f8f6" />
        <path
          d="M14.5 7.5v7.2a3 3 0 0 1-6 0"
          fill="none"
          stroke="#1f6b5c"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <circle cx="8.5" cy="14.6" r="1.55" fill="#c9a45c" />
      </svg>
    </div>,
    size,
  );
}
