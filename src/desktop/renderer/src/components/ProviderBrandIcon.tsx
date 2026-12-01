import React, { useEffect, useState } from "react";
import { getCachedProviderIconData, loadProviderIconData } from "./ProviderIconData.js";

export function ProviderBrandIcon({ iconId, className, fallback = null }: {
  iconId?: string | null;
  className?: string;
  fallback?: React.ReactNode;
}): React.JSX.Element {
  const [glyph, setGlyph] = useState(() => (iconId ? getCachedProviderIconData()?.data[iconId] ?? null : null));

  useEffect(() => {
    if (!iconId) {
      setGlyph(null);
      return;
    }
    let active = true;
    loadProviderIconData()
      .then((loaded) => { if (active) setGlyph(loaded.data[iconId] ?? null); })
      .catch(() => { if (active) setGlyph(null); });
    return () => { active = false; };
  }, [iconId]);

  if (!glyph) return <>{fallback}</>;
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="currentColor"
      viewBox={glyph.vb}
      dangerouslySetInnerHTML={{ __html: glyph.body }}
    />
  );
}
