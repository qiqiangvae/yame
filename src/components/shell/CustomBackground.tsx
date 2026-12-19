import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { loadBackgroundUrl } from '../../lib/background';
import { useApp } from '../../store';
import { t } from '../../i18n';

interface CustomBackgroundProps {
  /** Path relative to ~/.yame, e.g. `backgrounds/bg_ab12.png`. */
  rel: string | null;
  /** 0–100 dimming scrim, keeps text readable over bright photos. */
  scrim: number;
  /** 0–24 px blur. */
  blur: number;
}

/**
 * Renders the user's picture behind the workspace and restores the ambient
 * backdrop if the file has gone missing.
 */
export function CustomBackground({ rel, scrim, blur }: CustomBackgroundProps) {
  const [url, setUrl] = useState<string | null>(null);
  const failed = useRef(false);

  useEffect(() => {
    let cancelled = false;
    failed.current = false;
    setUrl(null);
    if (!rel) return undefined;

    const fallback = () => {
      if (cancelled || failed.current) return;
      failed.current = true;
      const state = useApp.getState();
      state.toast('error', t('toast.backgroundMissing'));
      state.setTheme({ background: 'ambient', backgroundImage: null });
    };

    loadBackgroundUrl(rel).then(
      (next) => {
        if (!cancelled) setUrl(next);
      },
      fallback,
    );

    return () => {
      cancelled = true;
    };
  }, [rel]);

  const style = { '--bg-scrim': (scrim / 100).toFixed(2) } as CSSProperties;
  const imageStyle: CSSProperties = {
    filter: blur > 0 ? `blur(${blur}px)` : undefined,
    transform: blur > 0 ? 'scale(1.04)' : undefined,
  };

  return (
    <div className="custom-background" style={style} aria-hidden="true">
      {url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          style={imageStyle}
          onError={() => {
            if (failed.current) return;
            failed.current = true;
            const state = useApp.getState();
            state.toast('error', t('toast.backgroundMissing'));
            state.setTheme({ background: 'ambient', backgroundImage: null });
          }}
        />
      ) : null}
      {url ? <div className="custom-background-scrim" /> : null}
    </div>
  );
}