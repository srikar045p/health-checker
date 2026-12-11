// Types for system-health-checker (ES module entry).
import monitor from './index.js';

export default monitor;
export declare const SystemHealthMonitor: monitor.SystemHealthMonitorConstructor;
export declare function createMonitor(options?: monitor.MonitorOptions): monitor.SystemHealthMonitor;

export type DiskInfo = monitor.DiskInfo;
export type NetworkSpeed = monitor.NetworkSpeed;
export type NetworkAddress = monitor.NetworkAddress;
export type HealthSample = monitor.HealthSample;
export type HealthAlert = monitor.HealthAlert;
export type ContainerInfo = monitor.ContainerInfo;
export type MetricScope = monitor.MetricScope;
export type HealthStatus = monitor.HealthStatus;
export type CurrentHealth = monitor.CurrentHealth;
export type HealthResponse = monitor.HealthResponse;
export type HealthResponseOptions = monitor.HealthResponseOptions;
export type LoggingOptions = monitor.LoggingOptions;
export type MonitorOptions = monitor.MonitorOptions;
export type AuthOption = monitor.AuthOption;
export type AuthFunction = monitor.AuthFunction;
export type MiddlewareOptions = monitor.MiddlewareOptions;
export type Middleware = monitor.Middleware;
export type SystemHealthMonitorInstance = monitor.SystemHealthMonitor;
