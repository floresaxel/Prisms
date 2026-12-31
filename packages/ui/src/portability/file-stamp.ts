/** An ISO instant as part of a file name: sortable, and with nothing in it a file system reads (V-23). */
export const fileStamp = (atIso: string): string =>
  atIso
    .replace('T', '_')
    .replace('Z', '')
    .replace(/[^A-Za-z0-9_-]/g, '-');
