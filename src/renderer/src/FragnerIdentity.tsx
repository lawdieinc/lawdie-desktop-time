import { useEffect, useState } from "react";

/** The Fragner demo's brand, in place of the Lawdie marks at the top of the sidebar. */
export function FragnerIdentity() {
    const [logo, setLogo] = useState<string | null>(null);
    useEffect(() => { void window.lawdie.billingLogo().then(setLogo); }, []);
    return <div className="fragner-identity">{logo && <img src={logo} alt="Fragner Seifert Pace & Mintz" draggable={false} />}</div>;
}
