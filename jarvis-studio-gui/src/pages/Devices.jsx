/* Devices.jsx — this phone, and what else JARVIS runs from it. */
import MobileRemotePC from "../components/MobileRemotePC";

export default function Devices({ open, onClose, remote }) {
  return open && <MobileRemotePC {...remote} onClose={onClose} />;
}
