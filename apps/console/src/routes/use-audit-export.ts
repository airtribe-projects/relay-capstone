import { useCallback, useRef, useState, type MouseEvent } from 'react';
import { useApi } from '../api/api-context.js';
import { ApiError } from '../api/api-fetch.js';
import { readExport } from '../api/endpoints.js';
import { saveFile } from '../app/save-file.js';
import { useToast } from '../components/toaster.js';

const TYPES = { csv: 'text/csv;charset=utf-8', jsonl: 'application/x-ndjson;charset=utf-8' };

/**
 * The audit export links' click (REQ-215b, REQ-735): the file is read through the api client,
 * so it carries the tab's workspace header and token. A plain link sent neither, and the api
 * then exported the workspace it last remembered for the user, not the one on screen.
 */
export function useAuditExport(file: string): {
  /** One export at a time: the links show as unavailable until it answers. */
  busy: boolean;
  exportFile: (event: MouseEvent<HTMLAnchorElement>, format: 'csv' | 'jsonl') => void;
} {
  const { client } = useApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // State lands on the next render; a quick second click must already see the first.
  const inFlight = useRef(false);
  const exportFile = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, format: 'csv' | 'jsonl') => {
      event.preventDefault();
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      const href = event.currentTarget.getAttribute('href') ?? '';
      readExport(client, href)
        .then(
          (text) => {
            saveFile(`${file}.${format}`, text, TYPES[format]);
          },
          (error: unknown) => {
            toast({
              title: 'Couldn’t export the audit log',
              description:
                error instanceof ApiError
                  ? error.message
                  : 'The console hit an error it didn’t expect.',
              tone: 'error',
            });
          },
        )
        .finally(() => {
          inFlight.current = false;
          setBusy(false);
        });
    },
    [client, toast, file],
  );
  return { busy, exportFile };
}
