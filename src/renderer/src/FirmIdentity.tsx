import { useEffect, useState } from "react";

/** A firm demo's brand, in place of the Lawdie marks at the top of the sidebar: the firm's logo, as billing has it. */
export function FirmIdentity({ firm }: { firm: string }) {
    const [logo, setLogo] = useState<string | null>(null);
    useEffect(() => { void window.lawdie.billingLogo().then(setLogo); }, []);
    return <div className="firm-identity">{logo && <img src={logo} alt={firm} draggable={false} />}</div>;
}
