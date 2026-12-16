import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Save, RefreshCw, FileText, Check, AlertCircle } from 'lucide-react';

interface Rect { x: number; y: number; w: number; h: number }

const RECT_KEY = 'nexterm-editor-rect';
const MIN_W = 360;
const MIN_H = 240;

function clampRect(r: Rect): Rect {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(Math.max(r.w, MIN_W), vw);
  const h = Math.min(Math.max(r.h, MIN_H), vh);
  const x = Math.min(Math.max(r.x, 0), vw - w);
  const y = Math.min(Math.max(r.y, 0), vh - h);
  return { x, y, w, h };
}

function initialRect(): Rect {
  try {
    const saved = JSON.parse(localStorage.getItem(RECT_KEY) || 'null');
    if (saved && [saved.x, saved.y, saved.w, saved.h].every((n) => typeof n === 'number')) {
      return clampRect(saved);
    }
  } catch { /* ignore */ }
  const w = Math.min(900, window.innerWidth - 64);
  const h = Math.round(window.innerHeight * 0.85);
  return clampRect({ x: (window.innerWidth - w) / 2, y: (window.innerHeight - h) / 2, w, h });
}

const HANDLES: { dir: string; className: string }[] = [
  { dir: 'n', className: 'top-0 left-3 right-3 h-1.5 cursor-ns-resize' },
  { dir: 's', className: 'bottom-0 left-3 right-3 h-1.5 cursor-ns-resize' },
  { dir: 'w', className: 'left-0 top-3 bottom-3 w-1.5 cursor-ew-resize' },
  { dir: 'e', className: 'right-0 top-3 bottom-3 w-1.5 cursor-ew-resize' },
  { dir: 'nw', className: 'top-0 left-0 w-3 h-3 cursor-nwse-resize' },
  { dir: 'ne', className: 'top-0 right-0 w-3 h-3 cursor-nesw-resize' },
  { dir: 'sw', className: 'bottom-0 left-0 w-3 h-3 cursor-nesw-resize' },
  { dir: 'se', className: 'bottom-0 right-0 w-3 h-3 cursor-nwse-resize' },
];

interface FileEditorProps {
  sessionId: string;
  filePath: string;
  fileName: string;
  onClose: () => void;
}

function FileEditor({ sessionId, filePath, fileName, onClose }: FileEditorProps) {
  const [content, setContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  const [editorFontSize, setEditorFontSize] = useState(14);
  const [rect, setRect] = useState<Rect>(() => initialRect());
  const rectRef = useRef<Rect>(rect);
  rectRef.current = rect;

  // Keep the window inside the viewport when the app window is resized
  useEffect(() => {
    const onResize = () => setRect((r) => clampRect(r));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // dir: 'move' or any combo of n/s/e/w (e.g. 'e', 'nw')
  const startDrag = (dir: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (dir === 'move' && (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...rectRef.current };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      let { x, y, w, h } = orig;
      if (dir === 'move') {
        x += dx;
        y += dy;
      } else {
        if (dir.includes('e')) w = orig.w + dx;
        if (dir.includes('s')) h = orig.h + dy;
        if (dir.includes('w')) {
          w = orig.w - dx;
          x = orig.x + dx;
          if (w < MIN_W) { x -= MIN_W - w; w = MIN_W; }
        }
        if (dir.includes('n')) {
          h = orig.h - dy;
          y = orig.y + dy;
          if (h < MIN_H) { y -= MIN_H - h; h = MIN_H; }
        }
      }
      setRect(clampRect({ x, y, w, h }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = '';
      try { localStorage.setItem(RECT_KEY, JSON.stringify(rectRef.current)); } catch { /* ignore */ }
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    window.electronAPI.getSettings()
      .then((s) => { if (s.editorFontSize) setEditorFontSize(s.editorFontSize); })
      .catch(() => undefined);
  }, []);

  const isDirty = content !== originalContent;

  const loadFile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await window.electronAPI.sftpReadFile(sessionId, filePath);
      if (result.success && result.content !== undefined) {
        setContent(result.content);
        setOriginalContent(result.content);
      } else {
        setError(result.error || 'Failed to read file');
      }
    } catch (err: any) {
      setError(err.message);
    }
    setLoading(false);
  }, [sessionId, filePath]);

  useEffect(() => {
    loadFile();
  }, [loadFile]);

  // Block background interaction (terminal xterm, resize handles) while the editor is open
  useEffect(() => {
    document.body.classList.add('editor-open');
    return () => document.body.classList.remove('editor-open');
  }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await Promise.race([
        window.electronAPI.sftpWriteFile(sessionId, filePath, content),
        new Promise<{ success: false; error: string }>((resolve) =>
          setTimeout(() => resolve({ success: false, error: 'Save timed out' }), 30000)),
      ]);
      if (result.success) {
        setOriginalContent(content);
        setSavedFlash(true);
        setTimeout(() => setSavedFlash(false), 2000);
      } else {
        setError(result.error || 'Failed to save file');
      }
    } catch (err: any) {
      setError(err.message);
    }
    setSaving(false);
  }, [sessionId, filePath, content]);

  // Ctrl+S to save
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isDirty) handleSave();
      }
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });

  const handleClose = () => {
    if (isDirty && !confirm('You have unsaved changes. Close anyway?')) return;
    onClose();
  };

  // The backdrop intentionally does NOT close the editor: only the X button or Esc do.
  return createPortal(
    <div className="fixed inset-0 z-[9999] bg-black/70 backdrop-blur-sm" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      <div
        className="absolute bg-terminal-bg rounded-xl shadow-2xl border border-border flex flex-col overflow-hidden"
        style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      >
        {/* Resize handles (left / right / top / bottom / corners) */}
        {HANDLES.map((hd) => (
          <div
            key={hd.dir}
            className={`absolute z-10 ${hd.className}`}
            onPointerDown={(e) => startDrag(hd.dir, e)}
          />
        ))}

        {/* Header (drag to move) */}
        <div
          className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-sidebar-bg shrink-0 cursor-move"
          onPointerDown={(e) => startDrag('move', e)}
        >
          <div className="flex items-center gap-2 min-w-0">
            <FileText size={15} className="text-accent shrink-0" />
            <span className="text-sm font-medium truncate">{fileName}</span>
            {isDirty && <span className="text-warning text-lg leading-none" title="Unsaved changes">•</span>}
            <span className="text-[10px] text-terminal-fg/40 truncate hidden sm:block">{filePath}</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {savedFlash && (
              <span className="flex items-center gap-1 text-xs text-success mr-2">
                <Check size={12} /> Saved
              </span>
            )}
            <button
              onClick={loadFile}
              className="p-1.5 rounded hover:bg-surface-light transition-colors"
              title="Reload"
              disabled={loading}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              onClick={handleSave}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-accent text-white text-xs font-medium hover:bg-accent-hover transition-colors disabled:opacity-40"
              disabled={!isDirty || saving}
              title="Save (Ctrl+S)"
            >
              {saving ? <RefreshCw size={12} className="animate-spin" /> : savedFlash ? <Check size={12} /> : <Save size={12} />}
              {saving ? 'Saving...' : savedFlash ? 'Saved' : 'Save'}
            </button>
            <button onClick={handleClose} className="p-1.5 rounded hover:bg-surface-light transition-colors" title="Close (Esc)">
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Error */}
        {error && (
          <div className="px-4 py-2 text-xs text-error bg-error/10 border-b border-error/20 flex items-center gap-2 shrink-0">
            <AlertCircle size={12} />
            <span>{error}</span>
          </div>
        )}

        {/* Editor */}
        <div className="flex-1 overflow-hidden relative">
          {loading ? (
            <div className="absolute inset-0 flex items-center justify-center text-terminal-fg/30">
              <RefreshCw size={20} className="animate-spin" />
            </div>
          ) : (
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              spellCheck={false}
              wrap="soft"
              className="w-full h-full resize-none bg-terminal-bg text-terminal-fg p-4 outline-none font-mono leading-relaxed overflow-x-hidden"
              style={{ fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Menlo, Monaco, monospace", tabSize: 4, fontSize: editorFontSize, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
              autoFocus
            />
          )}
        </div>

        {/* Status bar */}
        <div className="px-4 py-1.5 border-t border-border bg-sidebar-bg text-[10px] text-terminal-fg/40 flex items-center justify-between shrink-0">
          <span>{content.split('\n').length} lines · {content.length} chars</span>
          <span>{isDirty ? 'Modified' : 'Saved'} · Ctrl+S to save · Esc to close</span>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default FileEditor;
