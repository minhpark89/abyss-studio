/* Headless CLI runner for the Daily Autopilot Cycle (invoked manually or by Windows Task Scheduler). */
import {createFleetHub} from '../lib/fleet-hub.js';
import {createNicheRadar} from '../lib/niche-radar.js';
import {createSymphonyDaemon} from '../lib/symphony-daemon.js';
import {createChannelAutopilot} from '../lib/channel-autopilot.js';

const args = process.argv.slice(2);
const offline = args.includes('--offline');
const executeApproved = args.includes('--execute-approved') || process.env.ABYSS_AUTOPILOT_EXECUTE === '1';
const chIdx = args.indexOf('--channel');
const channels = chIdx >= 0 && args[chIdx + 1] ? [args[chIdx + 1]] : null;

const fleetHub = createFleetHub();
const radar = createNicheRadar({fleetHub});
const symphonyDaemon = createSymphonyDaemon({fleetHub});
const autopilot = createChannelAutopilot({radar, fleetHub, symphonyDaemon});

try {
  const report = await autopilot.runAutopilotCycle({channels, offline, executeApproved});
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} finally {
  fleetHub.db.close?.();
}
