import { sequence } from '@sveltejs/kit/hooks';

import { adminHeaders } from '#lib/server/admin/headers.ts';
import { handle as i18n } from '#lib/translations/index.ts';

// The i18n hook sets `<html lang>` and `dir` on every page it renders, prerendered or not.
export const handle = sequence(adminHeaders, i18n);
