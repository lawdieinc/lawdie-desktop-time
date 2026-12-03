import { useEffect, useState } from "react";

/** The Murphy demo's brand, in place of the Lawdie marks at the top of the sidebar. */
export function MurphyIdentity() {
    const [logo, setLogo] = useState<string | null>(null);
    useEffect(() => { void window.lawdie.billingLogo().then(setLogo); }, []);
    return <div className="murphy-identity">{logo && <img src={logo} alt="Murphy, Falcon & Murphy" draggable={false} />}</div>;
}
