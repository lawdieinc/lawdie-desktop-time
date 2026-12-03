import { useEffect, useState } from "react";

/** The Vanguard demo's brand, in place of the Lawdie marks at the top of the sidebar. */
export function VanguardIdentity() {
    const [logo, setLogo] = useState<string | null>(null);
    useEffect(() => { void window.lawdie.billingLogo().then(setLogo); }, []);
    return <div className="vanguard-identity">{logo && <img src={logo} alt="Vanguard Visa Law PC" draggable={false} />}</div>;
}
