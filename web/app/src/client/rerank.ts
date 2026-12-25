/** The best pick and the scored rows, which `data-ride` names. */
const rides = (pane: HTMLElement) => [
  ...pane.querySelectorAll<HTMLElement>('[data-ride]'),
];

/**
 * New scores are about to land. Call what this returns once they have: each row slides from where it was,
 * and the ones that read differently fade in (app.css draws both).
 */
export const rerank = (pane: HTMLElement) => {
  const before = new Map(
    rides(pane).map((ride) => [
      ride.dataset.ride,
      { top: ride.getBoundingClientRect().top, text: ride.textContent },
    ]),
  );
  return () => {
    const after = rides(pane);
    for (const ride of after) {
      delete ride.dataset.moved;
      delete ride.dataset.fresh;
    }
    const tops = after.map((ride) => ride.getBoundingClientRect().top);
    after.forEach((ride, i) => {
      const was = before.get(ride.dataset.ride);
      const by = was ? was.top - (tops[i] ?? was.top) : 0;
      if (by) {
        ride.style.setProperty('--from', `${by}px`);
        ride.dataset.moved = '';
      }
      if (was?.text !== ride.textContent) ride.dataset.fresh = '';
    });
  };
};
