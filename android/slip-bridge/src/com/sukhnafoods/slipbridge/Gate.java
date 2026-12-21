package com.sukhnafoods.slipbridge;

import java.net.InetAddress;
import java.util.Set;

/** Who may send print jobs (2026-12-21, PACT printing straight to the screens over Tailscale):
 *  - this screen itself (127.0.0.1: the Sukhna Print app),
 *  - the office / factory network (192.168.x.x, 10.x.x.x, 172.16-31.x.x: today's print path, kept as the rollback),
 *  - on Tailscale (100.64.0.0/10) ONLY the addresses in the allow list (the PACT robot box).
 *  Everything else is refused. Pure: tested without Android. */
final class Gate {
    private Gate() {}

    static boolean allowed(InetAddress a, Set<String> tailscaleAllowed) {
        if (a == null) return false;
        if (a.isLoopbackAddress()) return true;
        byte[] b = a.getAddress();
        if (b.length != 4) {
            // IPv4 mapped in IPv6 (::ffff:a.b.c.d)
            if (b.length == 16 && isMapped(b)) {
                byte[] v4 = {b[12], b[13], b[14], b[15]};
                return allowed4(v4, tailscaleAllowed);
            }
            return false;
        }
        return allowed4(b, tailscaleAllowed);
    }

    private static boolean isMapped(byte[] b) {
        for (int i = 0; i < 10; i++) if (b[i] != 0) return false;
        return (b[10] & 0xff) == 0xff && (b[11] & 0xff) == 0xff;
    }

    static boolean allowed4(byte[] b, Set<String> tailscaleAllowed) {
        int o0 = b[0] & 0xff, o1 = b[1] & 0xff;
        if (o0 == 127) return true;
        if (o0 == 192 && o1 == 168) return true;
        if (o0 == 10) return true;
        if (o0 == 172 && o1 >= 16 && o1 <= 31) return true;
        if (o0 == 100 && o1 >= 64 && o1 <= 127) {
            String ip = o0 + "." + o1 + "." + (b[2] & 0xff) + "." + (b[3] & 0xff);
            return tailscaleAllowed != null && tailscaleAllowed.contains(ip);
        }
        return false;
    }
}
