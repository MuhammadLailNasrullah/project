const { spawn } = require('node:child_process');

let tunnelProcess = null;
let tunnelState = {
  status: 'STOPPED', // 'STOPPED' | 'STARTING' | 'ONLINE' | 'ERROR'
  public_url: null,
  provider: null,
  started_at: null,
  error: null
};

function getTunnelStatus() {
  return { ...tunnelState };
}

function extractPublicHttpsUrl(text) {
  if (!text) return null;
  // Match localhost.run (.lhr.life), cloudflared (.trycloudflare.com), pinggy (.pinggy.link / .a.pinggy.online)
  const regex = /https:\/\/[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:lhr\.life|localhost\.run|trycloudflare\.com|pinggy\.link|a\.pinggy\.online)/i;
  const match = String(text).match(regex);
  return match ? match[0] : null;
}

function stopTunnel() {
  if (tunnelProcess) {
    try {
      tunnelProcess.kill();
    } catch {
      // ignore
    }
    tunnelProcess = null;
  }
  tunnelState = {
    status: 'STOPPED',
    public_url: null,
    provider: null,
    started_at: null,
    error: null
  };
  return getTunnelStatus();
}

function startTunnel(port = 3000, providerChoice = 'localhost.run') {
  if (tunnelProcess && (tunnelState.status === 'ONLINE' || tunnelState.status === 'STARTING')) {
    return Promise.resolve(getTunnelStatus());
  }

  stopTunnel();

  tunnelState = {
    status: 'STARTING',
    public_url: null,
    provider: providerChoice,
    started_at: new Date().toISOString(),
    error: null
  };

  return new Promise((resolve) => {
    let resolved = false;
    const finish = () => {
      if (!resolved) {
        resolved = true;
        resolve(getTunnelStatus());
      }
    };

    const sshArgs =
      providerChoice === 'pinggy'
        ? [
            '-p',
            '443',
            '-T',
            '-o',
            'StrictHostKeyChecking=no',
            '-o',
            'ServerAliveInterval=30',
            `-R0:127.0.0.1:${port}`,
            'a.pinggy.io'
          ]
        : [
            '-T',
            '-o',
            'StrictHostKeyChecking=no',
            '-o',
            'ServerAliveInterval=30',
            '-R',
            `80:127.0.0.1:${port}`,
            'nokey@localhost.run'
          ];

    try {
      const proc = spawn('ssh', sshArgs, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      tunnelProcess = proc;

      const onOutput = (chunk) => {
        const text = chunk.toString('utf8');
        const foundUrl = extractPublicHttpsUrl(text);
        if (foundUrl && tunnelState.status !== 'ONLINE') {
          tunnelState.status = 'ONLINE';
          tunnelState.public_url = foundUrl;
          tunnelState.error = null;
          console.log(`\n  🌍 [AKSES LUAR AKTIF] Buka di HP (4G/5G/Wi-Fi Luar): ${foundUrl}\n`);
          finish();
        }
      };

      proc.stdout.on('data', onOutput);
      proc.stderr.on('data', onOutput);

      proc.on('error', (err) => {
        tunnelState.status = 'ERROR';
        tunnelState.error = `Gagal menjalankan SSH Tunnel: ${err.message}`;
        tunnelProcess = null;
        finish();
      });

      proc.on('close', (code) => {
        if (tunnelProcess === proc) {
          tunnelProcess = null;
          if (tunnelState.status !== 'STOPPED') {
            tunnelState.status = 'ERROR';
            tunnelState.public_url = null;
            tunnelState.error = `Koneksi tunnel terputus (kode: ${code ?? 0}). Pastikan internet aktif.`;
          }
        }
        finish();
      });

      // Timeout 12 seconds if URL not yet received
      setTimeout(() => {
        if (tunnelState.status === 'STARTING') {
          finish();
        }
      }, 12000);
    } catch (err) {
      tunnelState.status = 'ERROR';
      tunnelState.error = err.message;
      finish();
    }
  });
}

process.on('exit', () => {
  if (tunnelProcess) {
    try {
      tunnelProcess.kill();
    } catch {
      // ignore
    }
  }
});

module.exports = {
  startTunnel,
  stopTunnel,
  getTunnelStatus,
  extractPublicHttpsUrl
};

