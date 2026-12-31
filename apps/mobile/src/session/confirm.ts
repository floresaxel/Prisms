/**
 * "Is this your computer?", before a password is typed (V-08, V-10).
 *
 * Any program on the network can say it is Prisms, and any web page can open a
 * `prisms://connect` link. The person is the only one who can tell: the computer's own
 * screen shows a code made from its key, and so does this.
 */
import { askFirst } from '../ui/pickers';
import { displayAddress, hostAndPort } from './address';
import { computerCode } from './computer-code';
import { pairedId, type Computer } from './server';

export async function confirmComputer(computer: Computer, { onYes, onNo }: { onYes: () => void; onNo?: () => void }): Promise<void> {
  const at = displayAddress(computer.origin);
  if (computer.id === null) {
    askFirst({ title: `Use the server at ${at}?`, text: 'Your email and password will go there. Only say yes if it is yours.', yes: 'Use it', onYes, onNo });
    return;
  }
  const code = await computerCode(computer.id);
  askFirst({
    title: 'Is this your computer?',
    text:
      `${computer.name ?? 'A computer'} answered at ${at}. Its code is\n\n${code}\n\n` +
      (computer.id === pairedId()
        ? 'It is the computer this phone knows already, at another address.'
        : `Open localhost:${hostAndPort(computer.origin).port}/phone on your computer. Say yes only if it shows the same code: your email and password will go there.`),
    yes: computer.id === pairedId() ? 'Use it' : 'Same code',
    no: 'No',
    onYes,
    onNo,
  });
}
