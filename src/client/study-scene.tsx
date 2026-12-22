import { type ReactNode, useState } from "react";
import lamp from "./lamp.webp";
import "./study-scene.css";

export function StudyScene({ children }: { children: ReactNode }) {
  const [lit, setLit] = useState(true);
  return (
    <div className="study-scene" data-lit={lit}>
      <div aria-hidden="true" className="study-backdrop" />
      <div aria-hidden="true" className="study-walnut" />
      <button
        type="button"
        className="study-lamp"
        aria-label="书桌台灯"
        aria-pressed={lit}
        onClick={() => setLit(!lit)}
      >
        <img src={lamp} alt="" width="480" height="610" draggable={false} />
      </button>
      {children}
    </div>
  );
}
