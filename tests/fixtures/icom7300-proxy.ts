import net from 'net';
import { execFileSync } from 'child_process';
import { getRigctldPath } from '../../server/rigctld.ts';

export interface Icom7300Proxy {
  port: number;
  /** Every command the app sent, without the extended-protocol prefix. */
  sent: string[];
  /** Current AGC time constant of the one modelled slot, in seconds (0 = OFF). */
  agcSeconds(): number;
  /** Current NB level as the "radio" holds it (Hamlib units, 0..1). */
  nbLevel(): number;
  /** The VFO the "radio" has selected (set by `V`). */
  vfo(): string;
  /** Split state as the "radio" holds it (set by `S`). */
  split(): { on: boolean; txVfo: string };
  stop(): Promise<void>;
}

/**
 * Stands in for an IC-7300 behind a real Dummy rigctld (issue #140). The Dummy rig can't
 * reproduce what the IC-7300 driver does, so this answers those commands itself and forwards
 * the rest to the real rigctld:
 *   - `dump_caps`: the real IC-7300 dump from the bundled rigctld (`-m 3073 -u`): Mfg Icom, NB 0..10, AGC_TIME
 *   - `v`: RPRT -11 (the IC-7300 driver has no get_vfo), while `V` (select VFO) and `S`/`s` (split) work
 *   - `G TUNE`: refused, as when the radio is outside its transmit bands
 *   - `L AGC 0`: refused (the radio has no OFF on 16 12); other speeds are stored
 *   - `L AGC_TIME x` / `l AGC_TIME`: one stateful slot, quantized like Hamlib's table
 *   - `L NB x`: refused above 1 (Icom scales to 0..255), stored otherwise
 */
export async function startIcom7300Proxy(
  upstreamPort: number,
  baseDir: string,
  opts: { initialAgc?: number; initialSeconds?: number } = {},
): Promise<Icom7300Proxy> {
  const dump = execFileSync(getRigctldPath(baseDir), ['-m', '3073', '-u'], { encoding: 'utf8' });
  const TABLE = [0, 0.1, 0.2, 0.3, 0.5, 0.8, 1.2, 1.6, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0];
  let agc = opts.initialAgc ?? 2;
  let seconds = opts.initialSeconds ?? 0.5;
  let nb = 0;
  let vfo = 'VFOA';
  let split = { on: false, txVfo: 'VFOB' };
  const sent: string[] = [];
  const sockets = new Set<net.Socket>();

  const answer = (cmd: string): string | null => {
    let m: RegExpMatchArray | null;
    if (cmd === 'dump_caps') return `dump_caps:\n${dump}\nRPRT 0\n`;
    if (cmd === 'v') return 'get_vfo:\nRPRT -11\n';
    if ((m = cmd.match(/^V (VFO[AB])$/))) {
      vfo = m[1];
      return `set_vfo: ${vfo}\nRPRT 0\n`;
    }
    if ((m = cmd.match(/^S ([01]) (VFO[AB])$/))) {
      split = { on: m[1] === '1', txVfo: m[2] };
      return 'set_split_vfo:\nRPRT 0\n';
    }
    if (cmd === 's') return `get_split_vfo: VFO\nSplit: ${split.on ? 1 : 0}\nTX VFO: ${split.txVfo}\nRPRT 0\n`;
    if (cmd === 'G TUNE') return 'vfo_op: TUNE\nRPRT -9\n';
    if (cmd === 'l AGC') return `get_level: AGC\n${agc}\nRPRT 0\n`;
    if ((m = cmd.match(/^L AGC (\d+)$/))) {
      if (m[1] === '0') return 'set_level: AGC 0\nRPRT -11\n';
      agc = parseInt(m[1], 10);
      return 'set_level: AGC\nRPRT 0\n';
    }
    if (cmd === 'l AGC_TIME') return `get_level: AGC_TIME\n${seconds.toFixed(6)}\nRPRT 0\n`;
    if ((m = cmd.match(/^L AGC_TIME ([\d.]+)$/))) {
      const v = parseFloat(m[1]);
      seconds = TABLE.filter((t) => t <= v).pop() ?? 0;
      return 'set_level: AGC_TIME\nRPRT 0\n';
    }
    if (cmd === 'l NB') return `get_level: NB\n${nb.toFixed(6)}\nRPRT 0\n`;
    if ((m = cmd.match(/^L NB ([\d.]+)$/))) {
      const v = parseFloat(m[1]);
      if (v > 1) return 'set_level: NB\nRPRT -1\n';
      nb = v;
      return 'set_level: NB\nRPRT 0\n';
    }
    return null; // forward
  };

  const server = net.createServer((client) => {
    const upstream = net.createConnection({ host: '127.0.0.1', port: upstreamPort });
    sockets.add(client);
    sockets.add(upstream);
    const cleanup = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on('error', cleanup);
    upstream.on('error', cleanup);
    client.on('close', cleanup);
    upstream.on('close', cleanup);
    upstream.on('data', (d) => client.write(d));

    let buf = '';
    client.on('data', (d) => {
      buf += d.toString();
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        const cmd = line.trim().replace(/^\+\\?/, '');
        sent.push(cmd);
        const reply = answer(cmd);
        if (reply !== null) client.write(reply);
        else upstream.write(line + '\n');
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as net.AddressInfo;

  return {
    port: addr.port,
    sent,
    agcSeconds: () => seconds,
    nbLevel: () => nb,
    vfo: () => vfo,
    split: () => split,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
