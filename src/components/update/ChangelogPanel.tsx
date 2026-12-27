import { useMemo } from 'react';
import { Modal } from '../ui/Modal';
import { Spinner } from '../ui';
import { useApp } from '../../store';
import {
  NOTE_SECTION_TITLES,
  parseReleaseNotes,
  renderInline,
  type NoteSection,
} from '../../lib/releaseNotes';
import { useT } from '../../i18n';

const RELEASE_URL = (version: string) =>
  `https://github.com/qiqiangvae/yame/releases/tag/v${version.replace(/^v/, '')}`;

async function openExternal(url: string): Promise<void> {
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } catch {
    // Browser preview and blocked openers still get a working link.
    window.open(url, '_blank', 'noreferrer');
  }
}

/** Sections in release-notes order, whatever order the markdown used. */
function orderedSections(sections: NoteSection[]): NoteSection[] {
  // An untitled group is the release body's own list; it goes first.
  const untitled = sections.filter((section) => section.title === '');
  const titled = NOTE_SECTION_TITLES.map((title) =>
    sections.find((section) => section.title === title),
  ).filter((section): section is NoteSection => Boolean(section));
  return [...untitled, ...titled];
}

/**
 * The release notes overlay: what changed in one version, grouped into
 * 新功能 / 优化 / 修复, with the full notes one click away on GitHub.
 */
export function ChangelogPanel() {
  const t = useT();
  const changelog = useApp((state) => state.overlays.changelog);
  const close = useApp((state) => state.closeChangelog);
  const version = changelog?.version ?? '';
  const notes = useMemo(
    () => (changelog ? parseReleaseNotes(changelog.notes) : null),
    [changelog],
  );

  if (!changelog) return null;

  const sections = notes ? orderedSections(notes.sections) : [];
  const url = RELEASE_URL(version);
  // "Just updated" only for the panel the app opens by itself after an update.
  const subtitle = changelog.firstRun
    ? t('update.changelog.subtitleFirstRun')
    : t('update.changelog.subtitle');

  const body = changelog.loading ? (
    <div className="changelog-state">
      <Spinner size={13} />
      <span>{t('update.changelog.loading')}</span>
    </div>
  ) : changelog.error ? (
    <div className="changelog-state is-error">
      {t('update.changelog.failed', { error: changelog.error })}
    </div>
  ) : sections.length === 0 ? (
    <div className="changelog-state">
      {notes?.intro
        ? notes.intro.split('\n').map((line, index) => (
            <p key={index} className="changelog-intro">
              {renderInline(line)}
            </p>
          ))
        : t('update.changelog.empty')}
    </div>
  ) : (
    <>
      {notes?.intro ? (
        <p className="changelog-intro">{renderInline(notes.intro.replace(/\n/g, ' '))}</p>
      ) : null}
      {sections.map((section) => (
        <section key={section.title || 'intro'} className="changelog-section">
          {section.title ? <h3>{section.title}</h3> : null}
          <ul>
            {section.items.map((item, index) => (
              <li key={index}>{renderInline(item)}</li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );

  return (
    <Modal
      open
      onClose={close}
      title={`Yame ${version}`}
      subtitle={subtitle}
      width={396}
      className="changelog-modal"
      footer={
        <div className="changelog-foot">
          <button
            type="button"
            className="changelog-link"
            onClick={() => void openExternal(url)}
          >
            {t('update.changelog.github')}
          </button>
          <button type="button" className="btn btn-primary" onClick={close}>
            {t('update.changelog.start')}
          </button>
        </div>
      }
    >
      <div className="changelog-body">{body}</div>
    </Modal>
  );
}