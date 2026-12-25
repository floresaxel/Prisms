/** Who is signed in, how syncing is going, and the one set of commands every screen writes through. */
import { createContext, useContext } from 'react';

import type { CommandContext, PrismsCommands } from '@prisms/ui';
import type { SessionUser } from '@prisms/ui/model/session-boot';

export type SyncPhase =
  /** Asking the server who is signed in. */
  | 'checking'
  /** Connected, or reconnecting by itself. */
  | 'on'
  /** The computer can't be reached. Everything still works; changes wait here. */
  | 'offline'
  /** The server no longer knows this sign-in: the password is needed again. */
  | 'expired';

export interface AppApi {
  user: SessionUser;
  ctx: CommandContext;
  commands: PrismsCommands;
  sync: {
    phase: SyncPhase;
    /** Everything the computer had when it was last reached is on this phone. */
    caughtUp: boolean;
    /** Ask again now. */
    retry: () => void;
    /** Ask for the password again, after the server ended this sign-in. */
    signInAgain: () => void;
  };
  signOut: () => void;
}

export const AppContext = createContext<AppApi | null>(null);
/** The commands on their own: they stay the same for as long as the account does, so what only writes is not redrawn when the connection comes or goes. */
export const CommandsContext = createContext<PrismsCommands | null>(null);

export function useApp(): AppApi {
  const api = useContext(AppContext);
  if (!api) throw new Error('useApp outside the signed-in app');
  return api;
}

export function useCmd(): PrismsCommands {
  const commands = useContext(CommandsContext);
  if (!commands) throw new Error('useCmd outside the signed-in app');
  return commands;
}
