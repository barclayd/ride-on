import { Check } from 'lucide-static';
import { on, type RemixNode, ref } from 'remix/component';
import { board } from './board.ts';
import { icon } from './icons.tsx';
import { hover, hovered } from './rows.tsx';
import { askText, deleteText, editRows } from './view.ts';

/** Edit Library (SPEC §7.10): every route with a tick, and one button that deletes them. */
export const editView = (query: string, search: RemixNode, focus: boolean) => {
  const { library, ticked } = board;
  if (!library) return null;
  const { count, rows } = editRows(
    library.routes,
    board.shortlist,
    query,
    board.units,
    board.plans,
  );
  return (
    <>
      <div class="panel-h">
        {search}
        <button
          class="btn done"
          type="button"
          mix={[
            on('click', () => board.close()),
            ref((node) => {
              if (focus) (node as HTMLElement).focus({ preventScroll: true });
            }),
          ]}
        >
          Done
        </button>
      </div>
      <div class="panel-s" tabindex={-1}>
        <div>
          <div class="section-h">
            <h3>Edit Library</h3>
            <span>{count}</span>
          </div>
          {rows.length > 0 && (
            <div class="list">
              {/* Native checkboxes; the tick is drawn by .radio. */}
              {rows.map((row) => {
                const picked = ticked.has(row.id);
                return (
                  <label
                    key={row.id}
                    class={`row pick${hovered(row.id)}`}
                    mix={hover(row.id)}
                  >
                    <input
                      class="sr"
                      type="checkbox"
                      checked={picked}
                      mix={on('change', () => board.tick(row.id))}
                    />
                    <span class={picked ? 'radio on del' : 'radio'}>
                      {picked && icon(Check)}
                    </span>
                    <span class="f1 minw0">
                      <span class="name">{row.name}</span>
                      <span class="sub">{row.facts}</span>
                      <span class="sub">{row.where}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </div>
      <div class="editbar">
        <button
          class={ticked.size ? 'btn del' : 'btn'}
          type="button"
          disabled={!ticked.size}
          mix={on('click', () => board.askDelete([...ticked]))}
        >
          {deleteText(ticked.size)}
        </button>
      </div>
    </>
  );
};

/** The question before deleting. Cancel has the focus, so Return alone never deletes. */
export const question = (ids: string[]) => {
  const { title, text } = askText(
    board.library?.routes.filter((route) => ids.includes(route.id)) ?? [],
    board.plans,
  );
  return (
    <div
      class="pop ask glass"
      role="alertdialog"
      aria-labelledby="ask-title"
      aria-describedby="ask-text"
      mix={on('keydown', (event) => {
        if (event.key === 'Escape') board.cancelAsk();
      })}
    >
      <div class="pop-h">
        <h3 id="ask-title">{title}</h3>
        <div id="ask-text" class="sub">
          {text}
        </div>
      </div>
      <div class="pop-a">
        <button
          class="btn"
          type="button"
          aria-disabled={board.deleting}
          mix={[
            on('click', () => board.cancelAsk()),
            ref((node) => (node as HTMLElement).focus()),
          ]}
        >
          Cancel
        </button>
        <button
          class="btn del"
          type="button"
          aria-disabled={board.deleting}
          mix={on('click', () => board.deleteAsked())}
        >
          Delete
        </button>
      </div>
    </div>
  );
};
