// The half hours a tour of the studio can start at, as the form posts them: the hours a recording can be booked in, every
// day. A placeholder until the studio says otherwise.
const FIRST = 9 * 60;
const COUNT = 18;

export const TOUR_MINUTES = 30;
export const TOUR_TIMES: readonly string[] = Array.from({ length: COUNT }, (_, i) => {
  const minutes = FIRST + i * TOUR_MINUTES;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
});
