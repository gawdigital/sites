// The admin's one address, for the modules that treat it differently: it has no language of its own in the path, is
// never indexed and never stored. Nothing here pulls in a stylesheet, so the server's hook can import it.
export const ADMIN = '/admin';

/** By the decoded path, as the router matches it: `/%61dmin` is the admin too. */
export const isAdmin = (pathname: string): boolean => {
  let path = pathname;
  try {
    path = decodeURI(pathname);
  } catch {
    // Not a path the router knows either.
  }
  return path === ADMIN || path.startsWith(`${ADMIN}/`);
};

/** The admin's page of the discounts. */
export const DISCOUNTS = `${ADMIN}/discounts`;

/** The admin's page of the recording prices. */
export const RECORDING = `${ADMIN}/recording`;

/** The admin's page of the calendars that block bookings. */
export const CALENDARS = `${ADMIN}/calendars`;
