import { IconFrame, type IconProps } from "@/components/icons/IconFrame";

export default function X(props: IconProps) {
    return (
        <IconFrame {...props}>
            <path d="M18 6L6 18" />
            <path d="M6 6l12 12" />
        </IconFrame>
    );
}
