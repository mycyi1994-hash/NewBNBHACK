// Deleting a hired agent, the same way from every place that offers it (the tab under the chart, the My agents
// page, the status card in the chat): one confirmation, one removal. Any of them asks with `useRemoveAsk()(id)`;
// the provider shows the question and, on yes, calls the app's one `onRemove` (which also takes an agent on auto
// off the server). Deleting sells nothing, and the question says so: what the agent bought stays in the vault (or,
// for an agent hired on the exchange, in the exchange account).
import { createContext, useContext, useState, type ReactNode } from 'react';
import { useT } from './i18n.ts';
import { hiredName, qtyText } from './hiredText.ts';
import { go } from './motion.tsx';
import { book, type HiredAgent } from './runner.ts';
import { Modal, useToast } from './ui.tsx';

const RemoveContext = createContext<(id: string) => void>(() => undefined);
/** Ask to delete a hired agent: opens the confirmation. Nothing is removed until the person confirms. */
export const useRemoveAsk = () => useContext(RemoveContext);

export function RemoveProvider({ hired, onRemove, children }: { hired: HiredAgent[]; onRemove: (id: string) => void; children: ReactNode }) {
  const { t } = useT();
  const toast = useToast();
  const [id, setId] = useState<string | null>(null);
  const h = id ? hired.find((x) => x.id === id) : undefined;
  const held = h ? book(h).qty : 0;
  const confirm = () => {
    if (!h) return;
    const name = hiredName(t, h);
    setId(null);
    // The row leaves as the list fades through (the panel under the chart, or the screen).
    go(() => onRemove(h.id), { scope: document.querySelector('.trade-page') ? 'dock' : 'screen' });
    toast(t.rmDone(name));
  };
  return (
    <RemoveContext.Provider value={setId}>
      {children}
      {h && (
        <Modal title={t.mineRemoveTitle} onClose={() => setId(null)} actions={<>
          <button className="btn-text" onClick={() => setId(null)}>{t.cancel}</button>
          <button className="btn danger rm-yes" onClick={confirm}>{t.mineRemove}</button>
        </>}>
          <div className="rm-body">
            <p><b>{hiredName(t, h)}</b> · {h.venue === 'cex' ? t.rmBodyCex : t.mineRemoveBody}</p>
            <ul>
              <li>{t.rmSellsNothing}</li>
              {held > 0 && <li className="rm-held">{(h.venue === 'cex' ? t.rmHeldCex : t.rmHeld)(`${qtyText(held)} ${h.asset}`)}</li>}
              {h.mode === 'auto' && <li className="rm-auto">{t.rmAuto}</li>}
            </ul>
          </div>
        </Modal>
      )}
    </RemoveContext.Provider>
  );
}
