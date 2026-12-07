import Image from "next/image";

const PHOTOS = [
  {
    src: "/landing/dorm.webp",
    width: 2400,
    height: 1556,
    alt: "A shared hostel room with wooden bunk beds, a fan and a window looking out to the sea",
    caption: "The room, bed by bed, each in one state",
  },
  {
    src: "/landing/resident.webp",
    width: 1600,
    height: 1067,
    alt: "A resident in a checked shirt smiling and holding a phone on a waterfront promenade",
    caption: "The resident, with dues and receipts on a phone",
  },
  {
    src: "/landing/study.webp",
    width: 1600,
    height: 1280,
    alt: "A young man sitting on a lawn beside a tall stack of books",
    caption: "The people the records are for",
  },
] as const;

/** Three photographs side by side (stacked at 320 px), each captioned with what the operator sees. */
export function PhotoBand() {
  return (
    <section
      aria-label="What an operator looks after"
      className="mx-auto w-full max-w-[1280px] px-5 pt-16 sm:px-8 sm:pt-20"
    >
      <ul className="grid gap-6 md:grid-cols-3">
        {PHOTOS.map((photo) => (
          <li key={photo.src}>
            <figure>
              <Image
                src={photo.src}
                alt={photo.alt}
                width={photo.width}
                height={photo.height}
                loading="lazy"
                sizes="(min-width: 1280px) 400px, (min-width: 768px) 33vw, calc(100vw - 40px)"
                className="h-80 w-full rounded-[28px] object-cover"
              />
              <figcaption className="mt-3 text-[15px] text-[var(--ld-muted)]">
                {photo.caption}
              </figcaption>
            </figure>
          </li>
        ))}
      </ul>
    </section>
  );
}
