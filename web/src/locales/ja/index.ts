import common from './common';
import auth from './auth';
import dashboard from './dashboard';
import monitor from './monitor';
import apps from './apps';
import websites from './websites';
import certificates from './certificates';
import databases from './databases';
import containers from './containers';
import files from './files';
import terminal from './terminal';
import schedules from './schedules';
import firewall from './firewall';
import backups from './backups';
import system from './system';
import nodes from './nodes';
import logs from './logs';
import mcp from './mcp';
import settings from './settings';

export default {
  ...common,
  ...auth,
  ...dashboard,
  ...monitor,
  ...apps,
  ...websites,
  ...certificates,
  ...databases,
  ...containers,
  ...files,
  ...terminal,
  ...schedules,
  ...firewall,
  ...backups,
  ...system,
  ...nodes,
  ...logs,
  ...mcp,
  ...settings,
};
