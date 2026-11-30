import { useEffect, useState } from "react";

/** The Davis demo's brand, in place of the Lawdie marks at the top of the sidebar. */
export function DavisIdentity() {
    const [logo, setLogo] = useState<string | null>(null);
    useEffect(() => { void window.lawdie.billingLogo().then(setLogo); }, []);
    return <div className="davis-identity">{logo && <img src={logo} alt="The Davis Law Group" draggable={false} />}</div>;
}
