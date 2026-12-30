# FT-710 Spectrum Scope Setup

The Yaesu FT-710 can stream its live spectrum waterfall to RigControl Web over USB. On Linux (and macOS when `libusb` is installed), RigControl Web communicates with the radio's FT4222H chip directly via system `libusb-1.0` — no proprietary FTDI `libft4222` download is required. On Windows (or as a fallback on Linux/macOS), FTDI's `libft4222` library is used.

This guide covers Linux (Arch, Fedora/RHEL, and Debian/Ubuntu), macOS, and Windows.

---

## Before you start

### One USB cable, three devices

Your FT-710 uses a single USB cable. When connected, your computer sees three separate USB devices exposed by that one cable:

| Device | Purpose |
|--------|---------|
| CP2105 (Silicon Labs) | CAT control serial port — used by rigctld |
| FT4222H (FTDI) | Spectrum scope data stream |
| USB Audio | Radio audio over USB |

You do not need a second cable for the spectrum scope.

### Enable the spectrum output on the radio

The spectrum USB output is off by default. Turn it on through the FT-710's menu:

1. Press the **FUNC** knob to open the menu.
2. Rotate or touch to **OPERATION SETTING**, then press **FUNC** to enter it.
3. Navigate to **GENERAL**.
4. Find **SCU-LAN10** and set it to **ON**.
5. Press **FUNC** (or wait about 3 seconds) to save the setting.
6. Touch **BACK** to return to normal operation.

---

## Linux

### Step 1 — Confirm the device is visible

With the radio connected and powered on, open a terminal and run:

```bash
lsusb | grep -i "0403:601c"
```

Expected output:
```
Bus 001 Device 003: ID 0403:601c Future Technology Devices International, Ltd FT4222H
```

If nothing appears, check that the USB cable is fully seated and that SCU-LAN10 is enabled in the radio (see above).

### Step 2 — Ensure `libusb-1.0` is installed

On Linux, `ft4222-scope-reader` loads the system `libusb-1.0` library (`libusb-1.0.so.0`) directly — **you do not need to download or install FTDI's proprietary `libft4222` package**.

The `.deb` and `.rpm` installers depend on `libusb` automatically. If you are running the AppImage or from source, verify `libusb-1.0` is installed:

- **Debian / Ubuntu:** `sudo apt install libusb-1.0-0`
- **Fedora / RHEL:** `sudo dnf install libusb1`
- **Arch Linux:** `sudo pacman -S libusb`

*(Optional fallback: if you ever need to force FTDI's proprietary `libft4222.so` instead of `libusb-1.0`, install `libft4222` into `/usr/local/lib`, run `sudo ldconfig`, and start RigControl Web with `FT4222_BACKEND=libft4222`.)*

### Step 3 — Allow non-root access to the USB device

Without this step, RigControl Web would need to run as root to read from the FT4222H. Create a udev rule to grant access automatically:

```bash
sudo tee /etc/udev/rules.d/50-ftdi-ft4222.rules > /dev/null << 'EOF'
# FTDI FT4222H (Yaesu FT-710 spectrum scope)
SUBSYSTEM=="usb", ATTRS{idVendor}=="0403", ATTRS{idProduct}=="601c", MODE="0660", GROUP="dialout", TAG+="uaccess"
EOF
```

This rule grants access two ways: `TAG+="uaccess"` covers users logged into the local graphical desktop (seat0), and `GROUP="dialout"` covers everyone else — including remote-desktop/RDP sessions, which systemd-logind does not treat as seat sessions and therefore does not grant `uaccess` ACLs to. Make sure your user is in the `dialout` group (the same group used for the radio's CAT serial port):

```bash
sudo usermod -aG dialout $USER
```

(Log out and back in for the new group membership to take effect.)

Apply the rule:

```bash
sudo udevadm control --reload-rules
sudo udevadm trigger
```

Unplug and reconnect the USB cable so the rule takes effect on the device.

> **Remote desktop / headless setups:** If you connect to this machine via a remote desktop session (e.g. GNOME Remote Desktop/RDP, VNC, X11 forwarding), `uaccess` alone is not enough — only `GROUP="dialout"` will grant your session access. If the scope still reports `Permission denied opening FT4222 device` (or `device not found (status 2)` when using `libft4222`) after confirming the device is connected, check `getfacl /dev/bus/usb/<bus>/<device>` (from `lsusb`) and confirm your user is in `dialout` (`groups`).

---

## macOS

### Step 1 — Confirm the device is visible

With the radio connected and powered on, open Terminal and run:

```bash
system_profiler SPUSBDataType | grep -A5 "FT4222"
```

You should see an entry for the FT4222H. If nothing appears, check the USB connection and confirm SCU-LAN10 is enabled in the radio (see above).

### Step 2 — Install `libusb` (recommended) or `libft4222`

If you have Homebrew installed, the simplest option is native `libusb`:

```bash
brew install libusb
```

Alternatively, you can download FTDI's macOS `libft4222` package from the [FT4222H Software Examples page](https://ftdichip.com/software-examples/ft4222h-software-examples/), extract it, and install it:

```bash
sudo cp libft4222.1.dylib /usr/local/lib/
sudo ln -sf /usr/local/lib/libft4222.1.dylib /usr/local/lib/libft4222.dylib
```

Verify the files are in place:

```bash
ls -l /usr/local/lib/libft4222*
```

### Step 3 — Remove the macOS quarantine flag (`libft4222` only)

If you installed `libusb` via Homebrew in Step 2, skip this step. If you manually downloaded FTDI's `libft4222` archive, macOS marks files downloaded from the internet as quarantined—remove the flag so the library can be loaded:

```bash
sudo xattr -d com.apple.quarantine /usr/local/lib/libft4222.1.dylib
```

No further configuration is needed for USB device access on macOS. If the app still cannot open the device, check **System Settings → Privacy & Security** for anything blocking USB access.

---

## Windows

### Step 1 — Confirm the device is visible

With the radio connected and powered on, open **Device Manager** (right-click the Start button → Device Manager).

Look for two **FT4222H** entries. They will typically appear under **Universal Serial Bus controllers** with the stock FTDI driver. You should see both **Interface 0** and **Interface 1** listed.

If they do not appear, check the USB connection and confirm SCU-LAN10 is enabled in the radio (see above).

> The CP2105 CAT serial port will appear separately under **Ports (COM & LPT)** — this is expected.

### Step 2 — Verify the FTDI D2XX driver is loaded

RigControl Web communicates with the FT4222H through FTDI's D2XX API, which requires the stock **FTDI driver** that Windows installs automatically. **Do not replace this driver** with WinUSB, libusb, or any other third-party driver — doing so will prevent the spectrum scope from working.

To verify the correct driver is loaded:

1. In Device Manager, right-click one of the **FT4222H** entries and choose **Properties**.
2. Go to the **Driver** tab.
3. The **Driver Provider** should be **FTDI**. If it shows **libusb-win32**, **WinUSB**, or anything else, the driver has been replaced and needs to be restored (see below).

**If the driver was replaced (e.g. by a third-party tool):**

1. In Device Manager, right-click the FT4222H device → **Uninstall device**.
2. Check **Attempt to remove the driver** and click **Uninstall**.
3. Repeat for the second FT4222H interface.
4. Unplug the FT-710's USB cable, wait a few seconds, and plug it back in.
5. Windows will automatically reinstall the stock FTDI driver.

### Step 3 — Install the FT4222 library files

Go to the [FT4222H Software Examples page](https://ftdichip.com/software-examples/ft4222h-software-examples/) and download the Windows package. It contains two DLL files that RigControl Web needs at runtime:

- `ftd2xx.dll`
- `LibFT4222-64.dll`

Copy both files to `%APPDATA%\RigControl Web\` (this is the same folder where RigControl Web stores its settings). To open this folder quickly, press **Win+R**, paste the following, and press Enter:

```
"%APPDATA%\RigControl Web"
```

If the `RigControl Web` folder does not exist yet, create it first.

> **Upgrading from a previous version?** If you previously placed the DLLs in the program directory (e.g. `C:\Program Files\RIGCONTROL WEB\`), the installer will automatically copy them to `%APPDATA%\RigControl Web` during the upgrade — no manual action required.

RigControl Web will show a clear error on startup if either file is missing.

---

## Enabling the spectrum scope in RigControl Web

Once the library is installed:

1. Open the **Spectrum Scope** panel settings (gear icon in the panel header).
2. Under **Spectrum Source**, select **FT-710 via USB**.
3. Turn on **Enable Spectrum Scope**.
4. The **Reader running** indicator turns green when the app has successfully connected to the device.

The waterfall should appear within a second or two. If it does not, check the error message next to the status indicator.

---

## Troubleshooting

### Status indicator is not green

Check the error message shown in the Spectrum Scope settings panel.

| Error | Most likely cause | Fix |
|-------|-------------------|-----|
| `Neither libusb-1.0 nor libft4222 could be loaded` | `libusb-1.0` not installed on Linux/macOS | Install `libusb` via your package manager (`libusb-1.0-0` / `libusb1` / `libusb` / `brew install libusb`) |
| `libft4222 not found` | Library not installed or not on search path (Windows or `FT4222_BACKEND=libft4222`) | On Windows, ensure `ftd2xx.dll` and `LibFT4222-64.dll` are in `%APPDATA%\RigControl Web` |
| `FT4222 device (0403:601c) not found` | Radio powered off, USB disconnected, or `SCU-LAN10` not enabled | Check USB cable, power on radio, enable `SCU-LAN10` and power-cycle |
| `device not found` + `using the FTDI D2XX driver` (Windows) | The FT4222H driver was replaced with WinUSB or libusb | Restore the stock FTDI driver — see Windows Step 2 |
| `Permission denied opening FT4222 device` / `LIBUSB_ERROR_ACCESS` (Linux) | udev rule missing or not applied | Redo Linux Step 3 and replug the USB cable |
| `FT4222 USB interface is busy` (Linux/macOS) | Another app (e.g. `wfview`) has the FT4222 interface open | Close the other application using the FT-710 scope |
| `device not found (status 2)` despite `lsusb` showing the device (Linux, `libft4222` backend) | Permission denied on the device node — common over remote desktop/RDP sessions, where `uaccess` ACLs are not granted | Redo Linux Step 3 with `GROUP="dialout"`, confirm your user is in `dialout` (`groups`), then replug the USB cable |
| `device not found` on macOS | USB access blocked by macOS security | Check **System Settings → Privacy & Security** for blocked USB access; if using `libft4222`, also verify the quarantine flag was removed |
| `libft4222 not found` on macOS | Quarantine flag still set (when using `libft4222`) | Run `brew install libusb` or remove the quarantine flag with `xattr -d` |

### Check the debug log

Start RigControl Web with `--debug-spectrum` for a detailed trace of the spectrum reader's activity:

**From the command line:**
```bash
./RigControl-Web-<version>.AppImage --debug-spectrum
```

**In development:**
```bash
npm run dev -- --debug-spectrum
```

Output appears in the terminal where you launched the app.

### Selecting a backend manually (Linux / macOS)

By default on Linux and macOS, `ft4222-scope-reader` loads the open-source system `libusb-1.0` library (`libusb-1.0.so.0` / `libusb-1.0.0.dylib`) and only falls back to FTDI's proprietary `libft4222` if `libusb-1.0` is not present. You can override this with `FT4222_BACKEND=libusb` or `FT4222_BACKEND=libft4222` in the environment.
