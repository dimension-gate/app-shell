import { BusinessError } from '@kit.BasicServicesKit';
import { connection } from '@kit.NetworkKit';

export class NetworkStatus {
  connected: boolean = false;
  type: string = 'unknown';
  metered: boolean = false;
}

export class NetworkPlugin {
  private emit: (event: string, data: Object) => void;
  private started: boolean = false;
  private net: connection.NetConnection | null = null;
  private registerCallback: ((error: BusinessError) => void) | null = null;

  constructor(emit: (event: string, data: Object) => void) {
    this.emit = emit;
  }

  private isCurrent(net: connection.NetConnection): boolean {
    return this.started && this.net === net;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    let net: connection.NetConnection;
    try {
      net = connection.createNetConnection();
    } catch {
      this.started = false;
      return;
    }
    this.net = net;
    try {
      net.on('netCapabilitiesChange', (info: connection.NetCapabilityInfo) => {
        if (this.isCurrent(net)) this.push();
      });
      net.on('netAvailable', (handle: connection.NetHandle) => {
        if (this.isCurrent(net)) this.push();
      });
      net.on('netLost', (handle: connection.NetHandle) => {
        if (this.isCurrent(net)) this.push();
      });
    } catch { /* The host still serves getStatus; change events are best effort. */ }
    const callback = (error: BusinessError): void => {
      if (error) return;
      if (this.isCurrent(net)) return;
      // stop() ran while register() was in flight; the listener now has to be detached.
      try { net.unregister(callback); } catch { /* Already detached. */ }
    };
    this.registerCallback = callback;
    try {
      net.register(callback);
    } catch { /* Permissions or service failures keep getStatus working. */ }
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    const net = this.net;
    const callback = this.registerCallback;
    this.net = null;
    this.registerCallback = null;
    if (net === null) return;
    try {
      if (callback !== null) net.unregister(callback);
    } catch { /* Already detached. */ }
  }

  private push(): void {
    this.getStatus().then(status => { this.emit('change', status); }).catch(() => {});
  }

  async getStatus(): Promise<Object> {
    const status = new NetworkStatus();
    try {
      status.connected = connection.hasDefaultNetSync();
      if (!status.connected) {
        status.type = 'none';
        status.metered = false;
        return status;
      }
      const handle = connection.getDefaultNetSync();
      const capabilities = connection.getNetCapabilitiesSync(handle);
      const bearers = capabilities.bearerTypes ?? [];
      if (bearers.includes(connection.NetBearType.BEARER_WIFI)) status.type = 'wifi';
      else if (bearers.includes(connection.NetBearType.BEARER_CELLULAR)) status.type = 'cellular';
      else if (bearers.includes(connection.NetBearType.BEARER_ETHERNET)) status.type = 'ethernet';
      else status.type = 'unknown';
      const nets = capabilities.networkCap ?? [];
      status.metered = !nets.includes(connection.NetCap.NET_CAPABILITY_NOT_METERED);
    } catch {
      status.connected = false;
      status.type = 'none';
      status.metered = false;
    }
    return status;
  }
}
