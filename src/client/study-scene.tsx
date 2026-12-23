import { type ReactNode, useState } from "react";
import lamp from "./lamp.webp";
import { studyDepth } from "./study-depth.ts";
import "./study-scene.css";

export function StudyScene({
  children,
  lampEnabled = true,
}: {
  children: ReactNode;
  lampEnabled?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  const [lit, setLit] = useState(true);
  return (
    <div
      ref={lampEnabled && loaded ? studyDepth : undefined}
      className="study-scene"
      data-lit={lampEnabled && loaded && lit}
    >
      <div aria-hidden="true" className="study-backdrop" />
      <div aria-hidden="true" className="study-walnut" />
      {lampEnabled && (
        <button
          hidden={!loaded}
          type="button"
          className="study-lamp"
          aria-label="书桌台灯"
          aria-pressed={lit}
          onClick={() => setLit(!lit)}
        >
          <img
            src={lamp}
            onLoad={() => setLoaded(true)}
            onError={() => setLoaded(false)}
            alt=""
            width="480"
            height="610"
            draggable={false}
          />
        </button>
      )}
      {children}
    </div>
  );
}
