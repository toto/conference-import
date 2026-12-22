import * as process from 'process';
import { Configuration, dumpNormalizedConference } from './importer/dumper';
import { serveEvents } from './server';
import { serveDebug } from './debug-server';
import { simulationModes } from './debug-server/simulate';
import { readFileSync, writeFileSync, unlinkSync } from 'fs';
import * as minimist from 'minimist';
import * as path from "path";
import * as fs from "fs";

enum COMMAND {
  IMPORT = 'import',
  SERVE = 'serve',
  DEBUG_SERVE = 'debug-serve',
}

function printHelp() {
  console.log("Help:");
  console.log("  -h|--help\tprint this help");
  console.log("  --import --config <config.json> --out <out.json>\timport a conference");
  console.log("  --serve [-J <dir>] [--response-filters <filters.json>] -- <out.json>...\tserve importer output");
  console.log("  --debug-serve [--port 5001] [--mode past|live|upcoming|original] [--response-filters <filters.json>] -- <out.json|API event URL>...");
  console.log("\t\tserve a simulated past/running/upcoming conference, controlled at /_debug/");
}

const argv = minimist(process.argv, 
  {'--': true, 
   alias: {
      pid: 'p', 
      help: 'h', 
      out: 'o',
      jsonDir: 'J'
    }
  });
const filtersPath: string | undefined = argv['response-filters'];
if (filtersPath !== undefined && (typeof filtersPath !== 'string' || !filtersPath)) {
  console.error('--response-filters needs a file');
  process.exit(1);
}
if (argv['help'] || argv._.length === 0) {
  printHelp();
  process.exit(0);
}

if (argv[COMMAND.IMPORT] && argv.config && argv.out) {
  const configFile = argv.config;
  const exportDir = argv.out;
  const config = JSON.parse(readFileSync(configFile, 'utf8')) as Configuration;
  
  dumpNormalizedConference(config, exportDir).then(() => { 
    console.info('Exported to', exportDir);
  }).catch(error => console.error(error.toString()));  

} else if (argv[COMMAND.DEBUG_SERVE]) {
  const sources = (argv["--"] ?? []).filter(arg => arg !== COMMAND.DEBUG_SERVE)
    .map(p => (/^https?:\/\//i.test(p) ? p : path.normalize(p)));
  if (argv.jsonDir) {
    const dirPath = path.normalize(argv.jsonDir);
    fs.readdirSync(dirPath, { withFileTypes: true })
      .filter(d => d.isFile() && d.name.endsWith('.json'))
      .forEach(d => sources.push(path.join(dirPath, d.name)));
  }
  if (sources.length === 0) {
    console.error("No sources. Pass importer output files or API event URLs (e.g. https://api.conference.systems/api/39c3) after --");
    process.exit(-1);
  }
  const mode = argv.mode ?? 'live';
  if (!simulationModes.includes(mode)) {
    console.error(`--mode must be one of ${simulationModes.join(', ')}`);
    process.exit(-1);
  }
  const num = (v: unknown) => (v === undefined ? undefined : Number(v));
  serveDebug(sources, {
    port: argv.port ? Number(argv.port) : undefined,
    filtersPath,
    defaults: {
      mode,
      liveDay: num(argv['live-day']),
      liveTime: argv['live-time'] !== undefined ? String(argv['live-time']) : undefined,
      daysAgo: num(argv['days-ago']),
      daysUntil: num(argv['days-until']),
    },
  }).catch(error => {
    console.error(error);
    process.exit(1);
  });
} else if (argv[COMMAND.SERVE] && argv["--"]) {

  let files: string[] = [];

  if (argv.jsonDir) {
    const dirPath = path.normalize(argv.jsonDir)
    console.info(dirPath)
    const dirEntries = fs.readdirSync(dirPath, {withFileTypes: true})
    for (const dirEnt of dirEntries) {
      if (!dirEnt.isFile()) continue;
      const filepath = path.join(dirPath, dirEnt.name);
      files.push(filepath);
    } 
  } else if (argv["--"]) {
    const paths = argv["--"].filter(arg => arg !== COMMAND.SERVE);
    files = paths.map(p => path.normalize(p));
  }

  if (files.length == 0) {
    console.error("No files to serve. Use -J or pass files after -- at the end")
    process.exit(-1);
  }

  if (argv.pid) {
    writeFileSync(argv.pid, `${process.pid}`, {flag: 'w'});
    process.on('SIGTERM', function () {
      unlinkSync(argv.pid);
      process.exit(0);
    });
    console.info(`Writing PID file to ${argv.pid}`);
  }

  
  serveEvents(files, undefined, undefined, filtersPath).then(() => {
    console.log('Serving…');
  }).catch(error => {
    console.error(error);
    process.exit(1);
  });
} else {
  printHelp();
}

    
