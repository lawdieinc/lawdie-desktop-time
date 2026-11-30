import { useEffect, useState } from "react";

export function DavisIdentity() {
    const [logo, setLogo] = useState<string | null>(null);
    useEffect(() => { void window.lawdie.billingLogo().then(setLogo); }, []);
    return <div className="davis-identity">
        {logo && <img src={logo} alt="The Davis Law Group" />}
        <strong>The Davis Law Group</strong>
        <span className="muted tiny">Grand Junction · Montrose</span>
    </div>;
}
