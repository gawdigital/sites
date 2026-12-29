// The admin's one address, for the modules that treat it differently: it has no language of its own in the path, is
// never indexed and never stored. Nothing here pulls in a stylesheet, so the server's hook can import it.
export const ADMIN = '/admin';

export const isAdmin = (pathname: string): boolean => pathname === ADMIN || pathname.startsWith(`${ADMIN}/`);
