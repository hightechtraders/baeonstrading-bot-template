import { observer } from 'mobx-react-lite';

type TAnnouncements = {
    is_mobile?: boolean;
    is_tablet?: boolean;
    handleTabChange: (item: number) => void;
};

const Announcements = observer((_props: TAnnouncements) => {
    return null;
});

export default Announcements;
