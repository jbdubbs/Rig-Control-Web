import { useState, useEffect, useRef } from "react";
import { Socket } from "socket.io-client";
import type { RigctldSettings, RigExtraCapabilities } from "../types";
import { EMPTY_RIG_EXTRA_CAPABILITIES } from "../utils/controlsRegistry";

interface UseRigctldOptions {
  socket: Socket | null;
}

// Hamlib's Dummy rigs (1, 6) have no serial port: the stand-in for radios without CAT control.
const isDummyRigNumber = (rigNumber: string) => rigNumber === "1" || rigNumber === "6";

export function isRigctldSettingsValid(settings: RigctldSettings): boolean {
  return !!(settings.rigNumber &&
    (settings.serialPort || isDummyRigNumber(settings.rigNumber)) &&
    settings.portNumber &&
    settings.ipAddress &&
    settings.serialPortSpeed);
}

export function dedupeRadiosById<T extends { id: string | number }>(list: T[]): T[] {
  return Array.from(new Map(list.map((r) => [r.id, r])).values());
}

export function useRigctld({ socket }: UseRigctldOptions) {
  // ── Settings & process state ───────────────────────────────────────────────
  const [rigctldSettings, setRigctldSettings] = useState({
    rigNumber: "",
    serialPort: "",
    portNumber: "4532",
    ipAddress: "127.0.0.1",
    serialPortSpeed: "38400",
    preampCapabilities: [] as string[],
    attenuatorCapabilities: [] as string[],
    agcCapabilities: [] as string[],
    nbSupported: false,
    nbLevelSupported: false,
    nbLevelRange: { min: 0, max: 1, step: 0.1 },
    nrSupported: false,
    nrLevelSupported: false,
    nrLevelRange: { min: 0, max: 1, step: 0.1 },
    rfLevelSupported: false,
    rfLevelRange: { min: 0, max: 1, step: 0.1 },
    rfPowerRange: { min: 0, max: 1, step: 0.01 },
    anfSupported: false,
    pttType: "rig" as "rig" | "dtr" | "rts" | "none" | "cm108",
    pttFile: "auto",
    pttGpio: 3,
    pttKey: "AltLeft",
  });
  const rigctldSettingsRef = useRef(rigctldSettings);
  useEffect(() => {
    rigctldSettingsRef.current = rigctldSettings;
  }, [rigctldSettings]);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [activeSettingsTab, setActiveSettingsTab] = useState<'rigctld' | 'cw' | 'admin' | 'diagnostics'>('rigctld');
  const [radios, setRadios] = useState<{ id: string; mfg: string; model: string }[]>([]);
  const [serialPorts, setSerialPorts] = useState<{ path: string; label: string }[]>([]);
  const [hidDevices, setHidDevices] = useState<{ path: string; label: string }[]>([]);
  const [rigctldProcessStatus, setRigctldProcessStatus] = useState<"running" | "stopped" | "error" | "already_running">("stopped");
  const [preampLevels, setPreampLevels] = useState<string[]>([]);
  const [attenuatorLevels, setAttenuatorLevels] = useState<string[]>([]);
  const [agcLevels, setAgcLevels] = useState<string[]>([]);
  const [rigctldLogs, setRigctldLogs] = useState<string[]>([]);
  const [rigctldVersionInfo, setRigctldVersionInfo] = useState<{ version: string | null; isSupported: boolean }>({ version: null, isSupported: true });
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  // ── Capability state (set by rigctld socket events, used by level sliders) ─
  const [nbCapabilities, setNbCapabilities] = useState({ supported: false, levelSupported: false, range: { min: 0, max: 1, step: 0.1 } });
  const [nrCapabilities, setNrCapabilities] = useState({ supported: false, levelSupported: false, range: { min: 0, max: 1, step: 0.066667 } });
  const [anfCapabilities, setAnfCapabilities] = useState({ supported: false });
  const [rigExtraCapabilities, setRigExtraCapabilities] = useState<RigExtraCapabilities>(EMPTY_RIG_EXTRA_CAPABILITIES);
  const [rfPowerCapabilities, setRfPowerCapabilities] = useState({ range: { min: 0, max: 1, step: 0.01 } });
  const [rfLevelCapabilities, setRfLevelCapabilities] = useState({ supported: false, range: { min: 0, max: 1, step: 0.1 } });

  const logEndRef = useRef<HTMLDivElement>(null);

  // ── Socket event registration ─────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const onSettingsData = (data: any) => {
      if (data.appVersion) setAppVersion(data.appVersion);
      if (data.settings) {
        setRigctldSettings(data.settings);
        if (data.settings.preampCapabilities) setPreampLevels(data.settings.preampCapabilities);
        if (data.settings.attenuatorCapabilities) setAttenuatorLevels(data.settings.attenuatorCapabilities);
        if (data.settings.agcCapabilities) setAgcLevels(data.settings.agcCapabilities);
        if (data.settings.rfPowerRange) setRfPowerCapabilities({ range: data.settings.rfPowerRange });
        if (data.settings.rfLevelRange) setRfLevelCapabilities({ supported: !!data.settings.rfLevelSupported, range: data.settings.rfLevelRange });
      }
      setSettingsLoaded(true);
    };

    const onRadiosList = (list: any) => {
      setRadios(dedupeRadiosById(list));
    };

    const onSerialPortsList = (list: { path: string; label: string }[]) => {
      setSerialPorts(list);
    };

    const onHidrawDevicesList = (list: { path: string; label: string }[]) => {
      setHidDevices(list);
    };

    const onRigctldStatus = (data: any) => {
      if (typeof data === 'string') {
        setRigctldProcessStatus(data as any);
      } else {
        setRigctldProcessStatus(data.status);
        if (data.logs) setRigctldLogs(data.logs);
        setRigctldVersionInfo({ version: data.version, isSupported: data.isVersionSupported });
      }
      setStatusLoaded(true);
    };

    const onRigctldLog = (lines: string[]) => {
      setRigctldLogs(prev => [...prev, ...lines].slice(-100));
    };

    const onTestResult = (result: { success: boolean; message: string }) => {
      setTestResult(result);
      setTimeout(() => setTestResult(null), 5000);
    };

    const onPreampCapabilities = (levels: string[]) => {
      setPreampLevels(levels);
      setRigctldSettings(prev => ({ ...prev, preampCapabilities: levels }));
    };

    const onAttenuatorCapabilities = (levels: string[]) => {
      setAttenuatorLevels(levels);
      setRigctldSettings(prev => ({ ...prev, attenuatorCapabilities: levels }));
    };

    const onAgcCapabilities = (levels: string[]) => {
      setAgcLevels(levels);
      setRigctldSettings(prev => ({ ...prev, agcCapabilities: levels }));
    };

    const onNbCapabilities = (data: { supported: boolean; levelSupported: boolean; range: { min: number; max: number; step: number } }) => {
      setNbCapabilities(data);
      setRigctldSettings(prev => ({ ...prev, nbSupported: data.supported, nbLevelSupported: data.levelSupported, nbLevelRange: data.range }));
    };

    const onNrCapabilities = (data: { supported: boolean; levelSupported: boolean; range: { min: number; max: number; step: number } }) => {
      setNrCapabilities(data);
      setRigctldSettings(prev => ({ ...prev, nrSupported: data.supported, nrLevelSupported: data.levelSupported, nrLevelRange: data.range }));
    };

    const onRigExtraCapabilities = (data: RigExtraCapabilities) => {
      setRigExtraCapabilities({ funcs: data?.funcs ?? [], levels: data?.levels ?? {}, ctcssTones: data?.ctcssTones ?? [] });
    };

    const onAnfCapabilities = (data: { supported: boolean }) => {
      setAnfCapabilities(data);
      setRigctldSettings(prev => ({ ...prev, anfSupported: data.supported }));
    };

    const onRfpowerCapabilities = (data: { range: { min: number; max: number; step: number } }) => {
      setRfPowerCapabilities(data);
      setRigctldSettings(prev => ({ ...prev, rfPowerRange: data.range }));
    };

    const onRflevelCapabilities = (data: { supported: boolean; range: { min: number; max: number; step: number } }) => {
      setRfLevelCapabilities(data);
      setRigctldSettings(prev => ({ ...prev, rfLevelSupported: data.supported, rfLevelRange: data.range }));
    };

    socket.on("settings-data", onSettingsData);
    socket.on("radios-list", onRadiosList);
    socket.on("serial-ports-list", onSerialPortsList);
    socket.on("hidraw-devices-list", onHidrawDevicesList);
    socket.on("rigctld-status", onRigctldStatus);
    socket.on("rigctld-log", onRigctldLog);
    socket.on("test-result", onTestResult);
    socket.on("preamp-capabilities", onPreampCapabilities);
    socket.on("attenuator-capabilities", onAttenuatorCapabilities);
    socket.on("agc-capabilities", onAgcCapabilities);
    socket.on("nb-capabilities", onNbCapabilities);
    socket.on("nr-capabilities", onNrCapabilities);
    socket.on("anf-capabilities", onAnfCapabilities);
    socket.on("rig-extra-capabilities", onRigExtraCapabilities);
    socket.on("rfpower-capabilities", onRfpowerCapabilities);
    socket.on("rflevel-capabilities", onRflevelCapabilities);

    return () => {
      socket.off("settings-data", onSettingsData);
      socket.off("radios-list", onRadiosList);
      socket.off("serial-ports-list", onSerialPortsList);
      socket.off("hidraw-devices-list", onHidrawDevicesList);
      socket.off("rigctld-status", onRigctldStatus);
      socket.off("rigctld-log", onRigctldLog);
      socket.off("test-result", onTestResult);
      socket.off("preamp-capabilities", onPreampCapabilities);
      socket.off("attenuator-capabilities", onAttenuatorCapabilities);
      socket.off("agc-capabilities", onAgcCapabilities);
      socket.off("nb-capabilities", onNbCapabilities);
      socket.off("nr-capabilities", onNrCapabilities);
      socket.off("anf-capabilities", onAnfCapabilities);
      socket.off("rig-extra-capabilities", onRigExtraCapabilities);
      socket.off("rfpower-capabilities", onRfpowerCapabilities);
      socket.off("rflevel-capabilities", onRflevelCapabilities);
    };
  }, [socket]);

  // ── Log auto-scroll ───────────────────────────────────────────────────────
  useEffect(() => {
    if (logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [rigctldLogs]);

  // ── Helpers ───────────────────────────────────────────────────────────────
  const isSettingsValid = () => isRigctldSettingsValid(rigctldSettings);

  return {
    // Settings & process state
    rigctldSettings, setRigctldSettings,
    rigctldSettingsRef,
    settingsLoaded, setSettingsLoaded,
    statusLoaded,
    isSettingsOpen, setIsSettingsOpen,
    activeSettingsTab, setActiveSettingsTab,
    radios,
    serialPorts,
    hidDevices,
    rigctldProcessStatus,
    preampLevels,
    attenuatorLevels,
    agcLevels,
    rigctldLogs, setRigctldLogs,
    rigctldVersionInfo,
    appVersion,
    testResult,
    // Capability state
    nbCapabilities,
    nrCapabilities,
    anfCapabilities,
    rigExtraCapabilities,
    rfPowerCapabilities,
    rfLevelCapabilities,
    // Refs
    logEndRef,
    // Helpers
    isSettingsValid,
  };
}
