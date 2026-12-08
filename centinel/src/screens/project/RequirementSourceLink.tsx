import { useState } from 'react';
import { invoke } from '@tauri-apps/api/tauri';
import { api } from '../../api/client';
import type { Artifact, SourceLocator } from '../../types';
import { displayPath } from '../../utils/displayPath';

export function compactRequirementPath(path: string) {
  const parts = path.split(/[/\\]/).filter(Boolean);
  const tail = parts.slice(-4).map(part => {
    const chars = Array.from(part);
    return chars.length > 10 ? `...${chars.slice(-10).join('')}` : part;
  });
  if (parts.length > tail.length) tail.unshift('...');
  return tail.join('/');
}

function sourcePosition(source: SourceLocator) {
  const page = source.page ? `page ${source.page}` : '';
  const lines = source.lineStart ? `line ${source.lineStart}${source.lineEnd && source.lineEnd > source.lineStart ? `–${source.lineEnd}` : ''}` : '';
  return [page, lines].filter(Boolean).join(' · ');
}

export function RequirementSourceLink({ source, artifact, header = false, onError }: {
  source: SourceLocator; artifact?: Artifact; header?: boolean; onError(message: string | null): void;
}) {
  const [opening, setOpening] = useState(false);
  const path = compactRequirementPath(source.filePath);
  const filename = artifact?.fileName.split(/[/\\]/).at(-1) || displayPath(source.filePath).split(/[/\\]/).at(-1) || path;
  const extension = /\.(md|markdown|txt|pdf|json|csv|ya?ml|docx?)$/i.exec(filename)?.[1].toLowerCase();
  const position = header ? '' : sourcePosition(source);
  const fullPath = position ? `${source.filePath} · ${position}` : source.filePath;

  const openSource = async () => {
    if (!artifact || !extension || opening) return;
    setOpening(true);
    onError(null);
    try {
      const saved = await api.getArtifactContent(artifact.projectId, artifact.id, artifact.versionId);
      if (saved.contentHash !== artifact.contentHash || (artifact.versionId && saved.versionId !== artifact.versionId)) {
        throw new Error('The saved document version could not be verified.');
      }
      if (typeof (window as Window & { __TAURI_IPC__?: unknown }).__TAURI_IPC__ === 'function') {
        await invoke('open_requirement_file', { extension, content: saved.content });
      } else {
        const bytes = Uint8Array.from(atob(saved.content), character => character.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: saved.mimeType ?? 'application/octet-stream' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch {
      onError(`Could not open ${filename}. Try again.`);
    } finally {
      setOpening(false);
    }
  };

  return <span className="pc-requirement-source">
    {artifact && extension ? <button type="button" className="ck-link" title={fullPath} disabled={opening}
      aria-label={`Open ${filename}${position ? ` · ${position}` : ''}`} onClick={() => void openSource()}>{path}</button>
      : <span title={fullPath}>{path}</span>}
    {position && <small>{position}</small>}
  </span>;
}
