//! Tor Browser's built-in bridges, for networks that block Tor. Copied from the Tor Project's own
//! list (`https://bridges.torproject.org/moat/circumvention/builtin`, the list Tor Browser refreshes
//! its built-ins from) on 2026-10-22; refresh them from there when they stop working.
//!
//! - obfs4: plain IP addresses, so no name is ever looked up. Makes Tor traffic look like noise;
//!   gets through networks that block the known Tor relays.
//! - snowflake: reaches Tor through short-lived volunteer proxies found via a domain-fronted
//!   broker; gets through most networks that also inspect traffic. Its names (broker front, STUN
//!   servers) are looked up by the transport through the app's private DNS (helpers/transport).
//!   `192.0.2.x` is a placeholder address the transport ignores.
//!
//! Not here: meek (Tor Browser's built-in meek line names no bridge fingerprint, which arti requires)
//! and webtunnel (Tor ships no built-in webtunnel bridges; they are handed out one by one).

/// Which built-in bridges to use.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bridges {
    Obfs4,
    Snowflake,
}

impl Bridges {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "obfs4" => Some(Self::Obfs4),
            "snowflake" => Some(Self::Snowflake),
            _ => None,
        }
    }

    /// The transport name the bridge lines use (what lyrebird is asked to provide).
    pub fn transport(self) -> &'static str {
        match self {
            Self::Obfs4 => "obfs4",
            Self::Snowflake => "snowflake",
        }
    }

    pub fn lines(self) -> &'static [&'static str] {
        match self {
            Self::Obfs4 => OBFS4,
            Self::Snowflake => SNOWFLAKE,
        }
    }
}

const OBFS4: &[&str] = &[
    "obfs4 212.83.43.95:443 BFE712113A72899AD685764B211FACD30FF52C31 cert=ayq0XzCwhpdysn5o0EyDUbmSOx3X/oTEbzDMvczHOdBJKlvIdHHLJGkZARtT4dcBFArPPg iat-mode=1",
    "obfs4 45.145.95.6:27015 C5B7CD6946FF10C5B3E89691A7D3F2C122D2117C cert=TD7PbUO0/0k6xYHMPW3vJxICfkMZNdkRrb63Zhl5j9dW3iRGiCx0A7mPhe5T2EDzQ35+Zw iat-mode=0",
    "obfs4 146.57.248.225:22 10A6CD36A537FCE513A322361547444B393989F0 cert=K1gDtDAIcUfeLqbstggjIw2rtgIKqdIhUlHp82XRqNSq/mtAjp1BIC9vHKJ2FAEpGssTPw iat-mode=0",
    "obfs4 37.218.245.14:38224 D9A82D2F9C2F65A18407B1D2B764F130847F8B5D cert=bjRaMrr1BRiAW8IE9U5z27fQaYgOhX1UCmOpg2pFpoMvo6ZgQMzLsaTzzQNTlm7hNcb+Sg iat-mode=0",
];

const SNOWFLAKE: &[&str] = &[
    "snowflake 192.0.2.4:80 8838024498816A039FCBBAB14E6F40A0843051FA fingerprint=8838024498816A039FCBBAB14E6F40A0843051FA url=https://1098762253.rsc.cdn77.org/ fronts=app.datapacket.com,www.datapacket.com ice=stun:stun.epygi.com:3478,stun:stun.uls.co.za:3478,stun:stun.voipgate.com:3478,stun:stun.mixvoip.com:3478,stun:stun.telnyx.com:3478,stun:stun.hot-chilli.net:3478,stun:stun.fitauto.ru:3478,stun:stun.m-online.net:3478 utls-imitate=hellorandomizedalpn",
    "snowflake 192.0.2.3:80 2B280B23E1107BB62ABFC40DDCC8824814F80A72 fingerprint=2B280B23E1107BB62ABFC40DDCC8824814F80A72 url=https://1098762253.rsc.cdn77.org/ fronts=app.datapacket.com,www.datapacket.com ice=stun:stun.epygi.com:3478,stun:stun.uls.co.za:3478,stun:stun.voipgate.com:3478,stun:stun.mixvoip.com:3478,stun:stun.telnyx.com:3478,stun:stun.hot-chilli.net:3478,stun:stun.fitauto.ru:3478,stun:stun.m-online.net:3478 utls-imitate=hellorandomizedalpn",
];

#[cfg(test)]
mod tests {
    use super::*;
    use arti_client::config::BridgeConfigBuilder;

    #[test]
    fn every_line_parses_and_uses_its_transport() {
        for bridges in [Bridges::Obfs4, Bridges::Snowflake] {
            assert!(!bridges.lines().is_empty());
            for line in bridges.lines() {
                assert!(line.starts_with(&format!("{} ", bridges.transport())), "{line}");
                line.parse::<BridgeConfigBuilder>().unwrap_or_else(|e| panic!("{line}: {e}"));
            }
        }
    }

    #[test]
    fn obfs4_bridges_are_ip_addresses() {
        for line in Bridges::Obfs4.lines() {
            let address = line.split(' ').nth(1).unwrap();
            assert!(address.parse::<std::net::SocketAddr>().is_ok(), "{address}");
        }
    }

    #[test]
    fn names_parse() {
        assert_eq!(Bridges::parse("obfs4"), Some(Bridges::Obfs4));
        assert_eq!(Bridges::parse("snowflake"), Some(Bridges::Snowflake));
        assert_eq!(Bridges::parse("meek"), None);
    }
}
