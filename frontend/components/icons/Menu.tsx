import { IconFrame, type IconProps } from "@/components/icons/IconFrame";

export default function Menu(props: IconProps) {
    return (
        <IconFrame {...props}>
            <path d="M3 12h18" />
            <path d="M3 6h18" />
            <path d="M3 18h18" />
        </IconFrame>
    );
}
