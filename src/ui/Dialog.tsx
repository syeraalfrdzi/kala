import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState
} from 'react';

// The app's own dialog, used instead of the browser's confirm() and prompt().
//
//   const ask = useDialog();
//   const ok = await ask({ title, body, confirmLabel, tone: 'danger' });
//   const name = await ask({ title, input: { label, placeholder } });
//   const mode = await ask({ title, buttons: [{ label, value, tone }, ...] });
//
// The promise resolves to the chosen button's value (true for the default
// confirm button), to the typed text when `input` is given, or to null when
// the dialog is dismissed (Cancel, Escape, or a click on the backdrop).
//
// It is built on <dialog>.showModal(), which already traps focus, closes on
// Escape, and makes the rest of the page inert.

export type DialogTone = 'primary' | 'danger' | 'plain';

export interface DialogButton<V = unknown> {
  label: string;
  value: V;
  tone?: DialogTone;
}

export interface DialogInput {
  label: string;
  placeholder?: string;
  maxLength?: number;
  initial?: string;
}

export interface DialogOptions<V = unknown> {
  title: string;
  body?: React.ReactNode;
  input?: DialogInput;
  buttons?: DialogButton<V>[];
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: DialogTone;
}

/**
 * What `ask` resolves to depends on how it is called: the typed text with
 * `input`, the chosen button's value with `buttons`, and `true` for a plain
 * confirm. Always `null` when the dialog is dismissed.
 */
export interface AskDialog {
  (options: DialogOptions & { input: DialogInput }): Promise<string | null>;
  <V>(options: DialogOptions<V> & { buttons: DialogButton<V>[] }): Promise<V | null>;
  (options: DialogOptions): Promise<true | null>;
}

interface DialogRequest {
  options: DialogOptions;
  resolve: (value: unknown) => void;
}

interface DialogProps extends DialogOptions {
  onClose: (value: unknown) => void;
}

const DialogContext = createContext<AskDialog | null>(null);

export function useDialog(): AskDialog {
  const ask = useContext(DialogContext);
  if (!ask) throw new Error('useDialog must be used inside <DialogProvider>');
  return ask;
}

export function DialogProvider({ children }: { children: React.ReactNode }) {
  const [request, setRequest] = useState<DialogRequest | null>(null);

  const ask = useCallback(
    (options: DialogOptions) => new Promise<unknown>((resolve) => setRequest({ options, resolve })),
    []
  ) as AskDialog;

  const finish = useCallback((value: unknown) => {
    setRequest((current) => {
      current?.resolve(value);
      return null;
    });
  }, []);

  return (
    <DialogContext.Provider value={ask}>
      {children}
      {request && <Dialog {...request.options} onClose={finish} />}
    </DialogContext.Provider>
  );
}

function Dialog({
  title,
  body,
  input,
  buttons,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  onClose
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const [text, setText] = useState(input?.initial || '');

  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);

  const actions: DialogButton[] = buttons || [{ label: confirmLabel, value: true, tone }];
  const valueOf = (button: DialogButton) => (input ? text.trim() : button.value);
  const blocked = !!input && !text.trim();

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      aria-describedby={body ? bodyId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose(null);
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose(null);
      }}
    >
      <form
        className="dialog-panel"
        onSubmit={(e) => {
          e.preventDefault();
          // Enter submits the first action: fine for a text prompt, and for a
          // plain confirm the focus starts on Cancel, so it is never a surprise.
          if (!blocked) onClose(valueOf(actions[0]));
        }}
      >
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        {body && (
          <div id={bodyId} className="dialog-body">
            {body}
          </div>
        )}

        {input && (
          <label className="dialog-field">
            <span>{input.label}</span>
            <input
              autoFocus
              value={text}
              maxLength={input.maxLength}
              placeholder={input.placeholder}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        )}

        <div className="dialog-actions">
          <button type="button" autoFocus={!input} onClick={() => onClose(null)}>
            {cancelLabel}
          </button>
          {actions.map((button, i) => (
            <button
              key={button.label}
              type={i === 0 && input ? 'submit' : 'button'}
              className={
                button.tone === 'danger' ? 'danger solid' : button.tone === 'plain' ? '' : 'primary'
              }
              disabled={blocked}
              onClick={i === 0 && input ? undefined : () => onClose(valueOf(button))}
            >
              {button.label}
            </button>
          ))}
        </div>
      </form>
    </dialog>
  );
}
