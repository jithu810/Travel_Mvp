// Asks one question in the terminal. A hidden answer (password, key) is never shown.
import readline from 'node:readline';
import { Writable } from 'node:stream';

export function ask(question, { hidden = false, cancelled = 'Cancelled.' } = {}) {
  const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stdout;
  if (hidden) process.stdout.write(question);
  const prompt = readline.createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve, reject) => {
    let answered = false;
    prompt.on('close', () => { if (!answered) reject(new Error(cancelled)); });
    prompt.question(hidden ? '' : question, answer => {
      answered = true;
      prompt.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}
